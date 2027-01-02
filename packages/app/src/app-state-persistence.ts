import type { AppFailure, SchemaFailureReason } from "./request-failure.js"
import { emptyGates, t, type ComfyTranslation, loadDocument, isPortEndpoint, type ConnectionId, type GateState, type Signal, type WorkflowDocument } from "@dinkster/core"
import type { FileFacts } from "./file-facts.js"
import { RequestFailure, supervisorApi } from "@dinkster/client"
import type { DinksterConnection, LookupClient, ConnectionStatus, LibraryProject, ProjectNeeds, PackInstallPlan, CompatSkip, PackInferenceUnavailable, RefreshableScopedClient, ReplacementProblem, SchemaRegistry, SupervisorProgress, SupervisorStatus, WorkerInfo } from "@dinkster/client"
import { MAX_SCALE, MIN_SCALE } from "@dinkster/canvas"
import pkg from "../package.json"
import { peekRecoveryStorage, recoveryStorage, refreshRecoveryStorage, type RecoveryStorage } from "./workflow-recovery-storage.js"
export type { SelectionExecutionScopes } from "./selection-execution-scopes.js";
import { parsePersistenceJson, persistenceJson, persistedWorkflowDigest, persistedWorkflowDocument } from "./workflow-persistence-value.js"
import { canUseHomeRecovery, documentAuthorityName, projectJournalSlots, scopedStorageKey } from "./projects.js"
import type { keptRegistry } from "./kept-schemas.js"
import { decodeSavedWorkflow, type WorkspaceSavedWorkflow, type WorkspaceTabMutation } from "./workspace-worker-authority.js"
import { randomWorkspaceId } from "./app-state-workspace-events.js"
import { isSessionOnlyEditorKind, type TabViewUpdate, type TabViewState } from "./app-state-navigation.js"

/** This frontend build's version, recorded in environment stamps it writes. */
export const FRONTEND_VERSION: string = (pkg as { version: string }).version;

const GATES_KEY = "dinkster.extensionGates";

export function loadGates(): GateState {
  try {
    const raw = globalThis.localStorage?.getItem(GATES_KEY);
    if (!raw) return emptyGates;
    const parsed = JSON.parse(raw) as Partial<GateState>;
    const gates = {
      packs: parsed.packs ?? {},
      categories: {},
      contributions: parsed.contributions ?? {},
    };
    saveGates(gates);
    return gates;
  } catch {
    return emptyGates; // malformed/unavailable storage never blocks startup
  }
}

export function saveGates(gates: GateState): void {
  try {
    globalThis.localStorage?.setItem(GATES_KEY, JSON.stringify(gates));
  } catch {
    // Storage unavailable (private mode, tests): gating still works in-session.
  }
}

// ---------------------------------------------------------------------------
// Open-tab persistence: a refresh must never lose working documents, saved
// or not. Live tabs (title + raw document bytes) and the active tab id are
// mirrored into browser storage on every mutation; frozen execution views
// are session-only (they are read-only projections of the execution store,
// which does not survive a refresh either). Versioned envelope: any parse
// failure or version mismatch falls back to the fixture seed tabs.
// ---------------------------------------------------------------------------

const TABS_KEY = "dinkster.openTabs";
const TABS_CANDIDATE_PREFIX = "dinkster.openTabsCandidate.";
const DOCUMENT_CANDIDATE_PREFIX = "dinkster.openTabsDocumentCandidate.";
const TAB_VIEW_PREFIX = "dinkster.tabView.";
const WORKSPACE_OPERATION_PREFIX = "dinkster.workspaceOperation.";
const WORKSPACE_PERSISTENCE_LOCK = "dinkster.openTabs.commit";

// Per-project storage/lock names, resolved lazily so the project scope set
// during bootstrap (before AppState construction) is what gets applied. The
// default project resolves to the unprefixed names above.
export const tabsKey = (): string => scopedStorageKey(TABS_KEY);
export const tabsCandidatePrefix = (): string =>
  scopedStorageKey(TABS_CANDIDATE_PREFIX);
export const documentCandidatePrefix = (): string =>
  scopedStorageKey(DOCUMENT_CANDIDATE_PREFIX);
export const workspaceOperationPrefix = (): string =>
  scopedStorageKey(WORKSPACE_OPERATION_PREFIX);
export const workspacePersistenceLock = (): string =>
  documentAuthorityName(WORKSPACE_PERSISTENCE_LOCK);

function parseTabViewUpdate(value: unknown): TabViewUpdate | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as {
    updatedAt?: unknown;
    sequence?: unknown;
    actorId?: unknown;
  };
  return Number.isSafeInteger(raw.updatedAt) &&
    (raw.updatedAt as number) >= 0 &&
    Number.isSafeInteger(raw.sequence) &&
    (raw.sequence as number) >= 0 &&
    typeof raw.actorId === "string"
    ? {
        updatedAt: raw.updatedAt as number,
        sequence: raw.sequence as number,
        actorId: raw.actorId,
      }
    : undefined;
}

function parseTabViewState(value: unknown): TabViewState | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as {
    graphViewports?: unknown;
    appScroll?: unknown;
  };
  const graphViewports =
    raw.graphViewports !== null &&
    typeof raw.graphViewports === "object" &&
    !Array.isArray(raw.graphViewports)
      ? Object.fromEntries(
          Object.entries(raw.graphViewports).flatMap(([graphId, candidate]) => {
            if (
              graphId.length === 0 ||
              candidate === null ||
              typeof candidate !== "object" ||
              Array.isArray(candidate)
            )
              return [];
            const viewport = candidate as {
              x?: unknown;
              y?: unknown;
              scale?: unknown;
              update?: unknown;
            };
            const update = parseTabViewUpdate(viewport.update);
            return Number.isFinite(viewport.x) &&
              Number.isFinite(viewport.y) &&
              Number.isFinite(viewport.scale) &&
              (viewport.scale as number) >= MIN_SCALE &&
              (viewport.scale as number) <= MAX_SCALE &&
              update !== undefined
              ? [
                  [
                    graphId,
                    {
                      x: viewport.x as number,
                      y: viewport.y as number,
                      scale: viewport.scale as number,
                      update,
                    },
                  ],
                ]
              : [];
          }),
        )
      : {};
  const rawAppScroll =
    raw.appScroll !== null &&
    typeof raw.appScroll === "object" &&
    !Array.isArray(raw.appScroll)
      ? (raw.appScroll as { scrollTop?: unknown; update?: unknown })
      : undefined;
  const rawAppScrollTop = rawAppScroll?.scrollTop;
  const validAppScrollTop =
    Number.isFinite(rawAppScrollTop) && (rawAppScrollTop as number) >= 0;
  const appScrollTop = validAppScrollTop ? (rawAppScrollTop as number) : 0;
  const appScrollUpdate = validAppScrollTop
    ? parseTabViewUpdate(rawAppScroll?.update)
    : undefined;
  return Object.keys(graphViewports).length > 0 || appScrollUpdate !== undefined
    ? {
        graphViewports,
        ...(appScrollUpdate === undefined
          ? {}
          : {
              appScroll: { scrollTop: appScrollTop, update: appScrollUpdate },
            }),
      }
    : undefined;
}

function compareTabViewUpdates(
  left: TabViewUpdate,
  right: TabViewUpdate,
): number {
  // Time wins; sequence orders one window's same-tick writes and actor id breaks cross-window ties.
  if (left.updatedAt !== right.updatedAt)
    return left.updatedAt - right.updatedAt;
  if (left.actorId === right.actorId) return left.sequence - right.sequence;
  return left.actorId.localeCompare(right.actorId);
}

function mergeTabViewStates(
  left: TabViewState | undefined,
  right: TabViewState | undefined,
): TabViewState | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  const graphViewports = { ...left.graphViewports };
  for (const [graphId, viewport] of Object.entries(right.graphViewports)) {
    const current = graphViewports[graphId];
    if (
      current !== undefined &&
      compareTabViewUpdates(viewport.update, current.update) < 0
    )
      continue;
    graphViewports[graphId] = viewport;
  }
  let appScroll = left.appScroll;
  if (
    right.appScroll !== undefined &&
    (appScroll === undefined ||
      compareTabViewUpdates(right.appScroll.update, appScroll.update) >= 0)
  ) {
    appScroll = right.appScroll;
  }
  return {
    graphViewports,
    ...(appScroll === undefined ? {} : { appScroll }),
  };
}

export function tabViewPrefix(tabId: string): string {
  return `${scopedStorageKey(TAB_VIEW_PREFIX)}${encodeURIComponent(tabId)}/`;
}

export function readTabViewState(
  tabId: string,
  initial?: TabViewState,
): TabViewState | undefined {
  let state = initial;
  try {
    const storage = globalThis.localStorage;
    const prefix = tabViewPrefix(tabId);
    for (let index = 0; storage && index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      state = mergeTabViewStates(
        state,
        parseTabViewState(JSON.parse(storage.getItem(key) ?? "null")),
      );
    }
  } catch {
    // Browser-local positions are optional when storage is unavailable.
  }
  return state;
}

export function tabViewStateForDocument(
  state: TabViewState | undefined,
  doc: unknown,
): TabViewState | undefined {
  if (state === undefined) return undefined;
  const graphs =
    doc !== null && typeof doc === "object" && !Array.isArray(doc)
      ? (doc as { graphs?: unknown }).graphs
      : undefined;
  const graphRecord =
    graphs !== null && typeof graphs === "object" && !Array.isArray(graphs)
      ? (graphs as Readonly<Record<string, unknown>>)
      : {};
  const graphViewports = Object.fromEntries(
    Object.entries(state.graphViewports).filter(([graphId]) =>
      Object.prototype.hasOwnProperty.call(graphRecord, graphId),
    ),
  );
  if (Object.keys(graphViewports).length === 0 && state.appScroll === undefined)
    return undefined;
  return {
    graphViewports,
    ...(state.appScroll === undefined ? {} : { appScroll: state.appScroll }),
  };
}

export interface PersistedTabs {
  readonly v: 1;
  readonly active: string;
  readonly workspaceRevision?: number;
  readonly workspaceOperationWatermarks?: Readonly<Record<string, number>>;
  readonly documentCandidateStages?: Readonly<Record<string, string>>;
  readonly tabs: readonly {
    readonly title: string;
    readonly doc: unknown;
    readonly recoveredAt?: number;
    readonly recoveredFrom?: { readonly title: string; readonly time?: number };
    readonly importPending?: true;
    readonly documentRevision?: number;
    readonly documentDirty?: true;
    readonly unsaved?: boolean;
    readonly savedWorkflow?: WorkspaceSavedWorkflow;
    readonly savedWorkflowRevision?: number;
    readonly library?: {
      readonly recordId: string;
      readonly revision: number;
      readonly baseUrl: string;
    };
    /** Center-region editor kind; absent = graph (pre-2.4 snapshots). */
    readonly editorKind?: string;
    /** Browser-local editor position; never sent to the workspace authority. */
    readonly viewState?: TabViewState;
  }[];
}

export function parsePersistedTabs(raw: string | null): PersistedTabs | undefined {
  try {
    if (!raw) return undefined;
    const parsed = parsePersistenceJson(raw) as Partial<PersistedTabs>;
    if (parsed.v !== 1 || !Array.isArray(parsed.tabs)) return undefined;
    return {
      v: 1,
      active: typeof parsed.active === "string" ? parsed.active : "",
      ...(Number.isSafeInteger(parsed.workspaceRevision) &&
      parsed.workspaceRevision! >= 0
        ? { workspaceRevision: parsed.workspaceRevision }
        : {}),
      ...(parsed.documentCandidateStages !== null &&
      typeof parsed.documentCandidateStages === "object"
        ? {
            documentCandidateStages: Object.fromEntries(
              Object.entries(parsed.documentCandidateStages).filter(
                ([lineage, stageId]) =>
                  lineage.length > 0 &&
                  typeof stageId === "string" &&
                  stageId.length > 0,
              ),
            ),
          }
        : {}),
      ...(parsed.workspaceOperationWatermarks !== null &&
      typeof parsed.workspaceOperationWatermarks === "object"
        ? {
            workspaceOperationWatermarks: Object.fromEntries(
              Object.entries(parsed.workspaceOperationWatermarks).filter(
                ([actorId, sequence]) =>
                  actorId.length > 0 &&
                  Number.isSafeInteger(sequence) &&
                  sequence >= 0,
              ),
            ),
          }
        : {}),
      tabs: parsed.tabs
        .filter(
          (
            t,
          ): t is {
            title: string;
            doc: unknown;
            recoveredAt?: number;
            recoveredFrom?: PersistedTabs["tabs"][number]["recoveredFrom"];
            documentRevision?: unknown;
            documentDirty?: unknown;
            unsaved?: unknown;
            savedWorkflow?: unknown;
            savedWorkflowRevision?: number;
            library?: PersistedTabs["tabs"][number]["library"];
            editorKind?: unknown;
            viewState?: unknown;
          } =>
            typeof t === "object" &&
            t !== null &&
            typeof (t as { title?: unknown }).title === "string" &&
            t.importPending !== true,
        )
        .map((t) => {
          const viewState = parseTabViewState(t.viewState);
          return {
            title: t.title,
            doc: t.doc,
            ...(typeof t.recoveredAt === "number" &&
            Number.isFinite(t.recoveredAt)
              ? { recoveredAt: t.recoveredAt }
              : {}),
            ...(typeof t.recoveredFrom?.title === "string"
              ? {
                  recoveredFrom: {
                    title: t.recoveredFrom.title,
                    ...(typeof t.recoveredFrom.time === "number" &&
                    Number.isFinite(t.recoveredFrom.time)
                      ? { time: t.recoveredFrom.time }
                      : {}),
                  },
                }
              : {}),
            ...(decodeSavedWorkflow(t.savedWorkflow) === undefined
              ? {}
              : { savedWorkflow: decodeSavedWorkflow(t.savedWorkflow)! }),
            ...(Number.isSafeInteger(t.savedWorkflowRevision) &&
            t.savedWorkflowRevision! >= 0
              ? { savedWorkflowRevision: t.savedWorkflowRevision }
              : {}),
            ...(typeof t.documentRevision === "number" &&
            Number.isSafeInteger(t.documentRevision) &&
            t.documentRevision >= 0
              ? { documentRevision: t.documentRevision }
              : {}),
            ...(t.documentDirty === true
              ? { documentDirty: true as const }
              : {}),
            ...(typeof t.unsaved === "boolean" ? { unsaved: t.unsaved } : {}),
            ...(t.library !== null &&
            typeof t.library === "object" &&
            typeof t.library.recordId === "string" &&
            typeof t.library.baseUrl === "string" &&
            Number.isSafeInteger(t.library.revision) &&
            t.library.revision >= 0
              ? { library: t.library }
              : {}),
            ...(typeof t.editorKind === "string" &&
            t.editorKind.length > 0 &&
            !isSessionOnlyEditorKind(t.editorKind)
              ? { editorKind: t.editorKind }
              : {}),
            ...(viewState === undefined ? {} : { viewState }),
          };
        }),
    };
  } catch {
    return undefined; // corrupt/unavailable storage never blocks startup
  }
}

export function persistedTabId(
  tab: PersistedTabs["tabs"][number],
): string | undefined {
  if (typeof tab.doc !== "object" || tab.doc === null) return undefined;
  const lineage = (tab.doc as { lineage?: unknown }).lineage;
  return typeof lineage === "string" && lineage.length > 0
    ? lineage
    : undefined;
}

function committedPersistedTab(
  tab: PersistedTabs["tabs"][number],
  documentRevision = tab.documentRevision ?? 0,
): PersistedTabs["tabs"][number] {
  const { documentDirty: _documentDirty, ...committed } = tab;
  return { ...committed, documentRevision };
}

interface PersistedDocumentCandidate {
  readonly v: 1;
  readonly stageId: string;
  readonly tab: PersistedTabs["tabs"][number];
}

function parsePersistedDocumentCandidate(
  raw: string | null,
): PersistedDocumentCandidate | undefined {
  try {
    if (!raw) return undefined;
    const parsed = parsePersistenceJson(
      raw,
    ) as Partial<PersistedDocumentCandidate>;
    if (
      parsed.v !== 1 ||
      typeof parsed.stageId !== "string" ||
      parsed.stageId.length === 0 ||
      typeof parsed.tab !== "object" ||
      parsed.tab === null
    )
      return undefined;
    const tab = parsePersistedTabs(
      persistenceJson({ v: 1, active: "", tabs: [parsed.tab] }),
    )?.tabs[0];
    if (!tab) return undefined;
    if (!persistedTabId(tab)) return undefined;
    return { v: 1, stageId: parsed.stageId, tab };
  } catch {
    return undefined;
  }
}

export function mergePersistedTabs(
  states: readonly PersistedTabs[],
  documentCandidates: readonly PersistedDocumentCandidate[],
  membership?: PersistedTabs,
  incorporatesClosedCandidate?: (
    candidate: PersistedDocumentCandidate,
    workspace: PersistedTabs,
  ) => boolean,
): PersistedTabs | undefined {
  let workspace = membership;
  if (workspace === undefined)
    for (const state of states) {
      if (
        !workspace ||
        (state.workspaceRevision ?? 0) >= (workspace.workspaceRevision ?? 0)
      )
        workspace = state;
    }
  if (!workspace) return undefined;
  const documents = new Map<string, PersistedTabs["tabs"][number]>();
  const committedDocumentRevisions = new Map<string, number>();
  const pendingDocumentRevisions = new Map<string, number>();
  const savedWorkflows = new Map<string, PersistedTabs["tabs"][number]>();
  const viewStates = new Map<string, TabViewState>();
  for (const state of membership === undefined
    ? states
    : [...states, membership])
    for (const tab of state.tabs) {
      const id = persistedTabId(tab);
      if (!id) continue;
      if (state === states[0])
        committedDocumentRevisions.set(id, tab.documentRevision ?? 0);
      if (
        tab.savedWorkflow !== undefined &&
        (!savedWorkflows.has(id) ||
          (tab.savedWorkflowRevision ?? 0) >=
            (savedWorkflows.get(id)!.savedWorkflowRevision ?? 0))
      )
        savedWorkflows.set(id, tab);
      const mergedViewState = mergeTabViewStates(
        viewStates.get(id),
        tab.viewState,
      );
      if (mergedViewState !== undefined) viewStates.set(id, mergedViewState);
      const current = documents.get(id);
      if (!current) {
        if (tab.documentDirty === true)
          pendingDocumentRevisions.set(id, tab.documentRevision ?? 0);
        documents.set(
          id,
          committedPersistedTab(
            tab,
            (tab.documentRevision ?? 0) + (tab.documentDirty === true ? 1 : 0),
          ),
        );
        continue;
      }
      const incomingRevision = tab.documentRevision ?? 0;
      const currentRevision = current.documentRevision ?? 0;
      // Storage enumeration order does not make an older dirty snapshot newer.
      if (
        tab.documentDirty === true &&
        incomingRevision < (pendingDocumentRevisions.get(id) ?? -1)
      )
        continue;
      if (
        tab.documentDirty === true &&
        persistenceJson(tab.doc) !== persistenceJson(current.doc)
      ) {
        documents.set(id, committedPersistedTab(tab, currentRevision + 1));
        pendingDocumentRevisions.set(id, incomingRevision);
      } else if (
        incomingRevision > currentRevision ||
        (incomingRevision === currentRevision &&
          persistenceJson(tab.doc) === persistenceJson(current.doc))
      ) {
        documents.set(id, committedPersistedTab(tab));
        pendingDocumentRevisions.delete(id);
      }
    }
  const documentCandidateStages = {
    ...(states[0]?.documentCandidateStages ?? {}),
  };
  for (const candidate of documentCandidates) {
    const id = persistedTabId(candidate.tab);
    if (!id) continue;
    const alreadyCommitted = documentCandidateStages[id] === candidate.stageId;
    const current = documents.get(id);
    // A pagehide edit based on the committed stage is newer than that stage.
    // Replaying the stage is only needed for snapshots from an older base.
    const committedRevision = committedDocumentRevisions.get(id);
    if (
      alreadyCommitted &&
      committedRevision !== undefined &&
      (pendingDocumentRevisions.get(id) ?? -1) >= committedRevision
    )
      continue;
    if (!workspace.tabs.some((tab) => persistedTabId(tab) === id)) {
      // A late Close-owned stage contributes its identity, never tab membership.
      if (!incorporatesClosedCandidate?.(candidate, workspace)) continue;
    } else if (!current) continue;
    if (
      current &&
      persistenceJson(candidate.tab.doc) !== persistenceJson(current.doc)
    ) {
      // Older window snapshots can replay after this stage was committed.
      // Restore its document without counting the same stage as another edit.
      documents.set(
        id,
        committedPersistedTab(
          candidate.tab,
          Math.max(
            candidate.tab.documentRevision ?? 0,
            current.documentRevision ?? 0,
          ) + (alreadyCommitted ? 0 : 1),
        ),
      );
    }
    documentCandidateStages[id] = candidate.stageId;
  }
  return {
    ...workspace,
    ...(Object.keys(documentCandidateStages).length > 0
      ? { documentCandidateStages }
      : {}),
    tabs: workspace.tabs.map((tab) => {
      const id = persistedTabId(tab);
      const document = id ? documents.get(id) : undefined;
      const saved = id ? savedWorkflows.get(id) : undefined;
      const {
        unsaved: _unsaved,
        library: _library,
        recoveredAt: _recoveredAt,
        recoveredFrom: _recoveredFrom,
        ...membershipTab
      } = tab;
      const mergedTab = document
        ? committedPersistedTab({
            ...membershipTab,
            doc: document.doc,
            ...(document.recoveredAt === undefined
              ? {}
              : { recoveredAt: document.recoveredAt }),
            ...(document.recoveredFrom === undefined
              ? {}
              : { recoveredFrom: document.recoveredFrom }),
            ...(document.unsaved === undefined
              ? {}
              : { unsaved: document.unsaved }),
            ...(document.library === undefined
              ? {}
              : { library: document.library }),
            ...(document.documentRevision === undefined
              ? {}
              : { documentRevision: document.documentRevision }),
          })
        : tab;
      const { viewState: _viewState, ...withoutViewState } = mergedTab;
      const viewState = id
        ? tabViewStateForDocument(viewStates.get(id), mergedTab.doc)
        : undefined;
      return {
        ...withoutViewState,
        ...(saved === undefined
          ? {}
          : {
              savedWorkflow: saved.savedWorkflow!,
              savedWorkflowRevision: saved.savedWorkflowRevision ?? 0,
              unsaved:
                saved.savedWorkflow?.sourceDigest !== undefined
                  ? saved.savedWorkflow.title !== mergedTab.title ||
                    saved.savedWorkflow.sourceDigest !==
                      persistedWorkflowDigest(mergedTab.doc)
                  : (document?.unsaved ?? true),
            }),
        ...(viewState === undefined ? {} : { viewState }),
      };
    }),
  };
}

export function loadPersistedTabStates(
  storageKey = scopedStorageKey,
  explicitStorage?: RecoveryStorage,
): {
  readonly states: readonly PersistedTabs[];
  readonly candidates: readonly {
    readonly key: string;
    readonly raw: string;
  }[];
  readonly documentCandidates: readonly (PersistedDocumentCandidate & { key: string; raw: string })[];
} {
  const states: PersistedTabs[] = [];
  const candidates: { key: string; raw: string }[] = [];
  const documentCandidates: (PersistedDocumentCandidate & { key: string; raw: string })[] = [];
  try {
    const storage = explicitStorage ?? recoveryStorage(storageKey(TABS_KEY));
    if (!storage) return { states, candidates, documentCandidates };
    const canonical = parsePersistedTabs(storage.getItem(storageKey(TABS_KEY)));
    if (canonical) states.push(canonical);
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(storageKey(DOCUMENT_CANDIDATE_PREFIX))) {
        const raw = storage.getItem(key);
        const candidate = parsePersistedDocumentCandidate(raw);
        if (
          raw &&
          candidate &&
          key ===
            `${storageKey(DOCUMENT_CANDIDATE_PREFIX)}${encodeURIComponent(persistedTabId(candidate.tab)!)}`
        ) {
          documentCandidates.push({ ...candidate, key, raw });
        }
        continue;
      }
      if (!key?.startsWith(storageKey(TABS_CANDIDATE_PREFIX))) continue;
      const raw = storage.getItem(key);
      const candidate = parsePersistedTabs(raw);
      if (!raw || !candidate) continue;
      candidates.push({ key, raw });
      states.push(candidate);
    }
  } catch {
    return { states, candidates, documentCandidates };
  }
  return { states, candidates, documentCandidates };
}

/** Count recoverable dirty tabs without opening an editor or changing its scope. */
export async function projectUnsavedWorkflowCount(
  projectId: string,
  personId: string,
  projectUid?: string,
): Promise<number> {
  if (projectUid && canUseHomeRecovery()) {
    try {
      const { HomeWorkflowRecovery } = await import('./home-workflow-recovery.js');
      let after: string | undefined;
      const seen = new Set<string>();
      let count = 0;
      do {
        const page = await supervisorApi('').home.listRecovery(projectId, { personId, projectUid }, after);
        for (const slot of page.slots) {
          const key = (base: string) => scopedStorageKey(base, { projectId, personId, bindingId: slot.bindingId }, 0);
          const storage = await peekRecoveryStorage(key(TABS_KEY));
          const local = loadPersistedTabStates(key, storage);
          const localTabs = mergePersistedTabs(local.states, local.documentCandidates);
          const recovery = new HomeWorkflowRecovery(projectId, slot);
          try {
            const restored = await recovery.restore(storage?.getItem(`${key(TABS_KEY)}.homeJournal`) ?? null,
              localTabs && persistenceJson(localTabs));
            if (restored) count += unsavedWorkflowCount({ states: [restored], candidates: [], documentCandidates: [] });
          } finally { recovery.dispose(); }
        }
        if (page.next === null) return count;
        if (seen.has(page.next)) throw new Error('Workflow recovery pagination did not advance');
        seen.add(page.next);
        after = page.next;
      } while (true);
    } catch (error) {
      if (!(error instanceof RequestFailure) || (error.status !== 403 && error.status !== 404)) throw error;
    }
  }
  const counts = await Promise.all(projectJournalSlots(projectId).map(async (slot) => {
    const key = (base: string) => scopedStorageKey(base, { projectId, personId }, slot);
    const storage = await peekRecoveryStorage(key(TABS_KEY));
    return unsavedWorkflowCount(loadPersistedTabStates(key, storage));
  }));
  return counts.reduce((total, count) => total + count, 0);
}

function unsavedWorkflowCount(recovery: ReturnType<typeof loadPersistedTabStates>): number {
  const persisted = mergePersistedTabs(
    recovery.states,
    recovery.documentCandidates,
  );
  const ids = new Set<string>();
  for (const entry of persisted?.tabs ?? []) {
    const document = persistedWorkflowDocument(entry.doc);
    if (
      document &&
      persisted?.tabs.find((tab) => persistedTabId(tab) === document.lineage)
        ?.unsaved !== false
    ) {
      ids.add(document.lineage);
    }
  }
  return ids.size;
}

export function loadWorkspaceOperations(): readonly WorkspaceTabMutation[] {
  const operations: WorkspaceTabMutation[] = [];
  try {
    const storage = recoveryStorage(tabsKey());
    if (!storage) return operations;
    const recovery = loadPersistedTabStates();
    const recovered = mergePersistedTabs(
      recovery.states,
      recovery.documentCandidates,
    );
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(workspaceOperationPrefix())) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      const operation = JSON.parse(raw) as WorkspaceTabMutation & {
        importPending?: string[];
      };
      if (
        typeof operation.opId === "string" &&
        key === `${workspaceOperationPrefix()}${operation.opId}`
      ) {
        // A creation journal can precede deferred import replacements. It is
        // membership evidence, never a substitute for the completed workflow.
        if (
          operation.importPending?.some(
            (id) => !recovered?.tabs.some((tab) => persistedTabId(tab) === id),
          )
        )
          continue;
        operations.push({
          ...operation,
          additions: operation.additions.map((entry) => {
            if (!operation.importPending?.includes(entry.id)) return entry;
            const document = loadDocument(
              recovered!.tabs.find((tab) => persistedTabId(tab) === entry.id)!
                .doc,
            ).document;
            return document === undefined ? entry : { ...entry, document };
          }),
        });
      }
    }
  } catch {
    return [];
  }
  return orderWorkspaceOperations(operations);
}

export function orderWorkspaceOperations(
  operations: readonly WorkspaceTabMutation[],
): readonly WorkspaceTabMutation[] {
  return [...operations].sort((left, right) => {
    if (left.actorId === right.actorId) return left.sequence - right.sequence;
    return (
      left.baseRevision - right.baseRevision ||
      left.actorId.localeCompare(right.actorId)
    );
  });
}

export function removeWorkspaceOperation(opId: string): void {
  try {
    recoveryStorage(tabsKey())?.removeItem(
      `${workspaceOperationPrefix()}${opId}`,
    );
  } catch {
    // A harmless replay remains if storage is unavailable during cleanup.
  }
}

export function commitPersistedTabs(
  state: PersistedTabs | undefined,
  actorId: string,
  acknowledged: () => readonly {
    readonly opId: string;
    readonly revision: number;
  }[],
  stage: (
    key: string,
    value: object,
    documents: readonly {
      readonly document: WorkflowDocument;
      readonly revision: number;
    }[],
  ) => Promise<string | undefined>,
  onCommitted: (committed: PersistedTabs) => void,
  onRetired: (retired: readonly string[], committed: PersistedTabs) => void,
  incorporatesClosedCandidate: (
    candidate: PersistedDocumentCandidate,
    workspace: PersistedTabs,
  ) => boolean,
  queueCommit: (commit: () => Promise<void>) => void,
): void {
  const storage = recoveryStorage(tabsKey());
  if (!storage) return;
  const scope = tabsKey();
  const staging: Promise<unknown>[] = [];
  if (state !== undefined)
    try {
      // Document staging and retirement share the canonical commit lock.
      for (const tab of state.tabs) {
        const id = persistedTabId(tab);
        if (!id || tab.documentDirty !== true) continue;
        const candidate: PersistedDocumentCandidate = {
          v: 1,
          stageId: randomWorkspaceId("stage"),
          tab,
        };
        const document = persistedWorkflowDocument(tab.doc);
        if (!document) return;
        staging.push(
          stage(
            `${documentCandidatePrefix()}${encodeURIComponent(id)}`,
            candidate,
            [{ document, revision: tab.documentRevision ?? 0 }],
          ),
        );
      }
      // pagehide cannot await Web Locks, so leave a synchronous workspace recovery source too.
      const documents = state.tabs.map((tab) => ({
        document: persistedWorkflowDocument(tab.doc)!,
        revision: tab.documentRevision ?? 0,
      }));
      if (documents.some(({ document }) => !document)) return;
      // Preserve dirty documents if pagehide prevents the locked stage from running.
      staging.push(
        stage(`${tabsCandidatePrefix()}${actorId}`, state, documents),
      );
    } catch {
      return;
    }
  const commit = async (): Promise<void> => {
    try {
      if (tabsKey() !== scope || recoveryStorage(scope) !== storage) return;
      const loaded = loadPersistedTabStates();
      const merged = mergePersistedTabs(
        loaded.states,
        loaded.documentCandidates,
        undefined,
        incorporatesClosedCandidate,
      );
      if (!merged) return;
      const documents = merged.tabs.map((tab) => ({
        document: persistedWorkflowDocument(tab.doc)!,
        revision: tab.documentRevision ?? 0,
      }));
      if (documents.some(({ document }) => !document)) return;
      const operations = acknowledged()
        .filter(({ revision }) => revision <= (merged.workspaceRevision ?? 0))
        .map(({ opId }) => ({
          opId,
          raw: storage.getItem(`${workspaceOperationPrefix()}${opId}`),
        }));
      const documentStages = loaded.documentCandidates.map((candidate) => {
        const id = persistedTabId(candidate.tab)!;
        return { id, key: candidate.key, stageId: candidate.stageId, raw: candidate.raw };
      });
      const admission = stage(tabsKey(), merged, documents);
      await admission
        .then(async (admitted) => {
          const cleanup = (): void => {
            if (tabsKey() !== scope || recoveryStorage(scope) !== storage)
              return;
            if (
              admitted === undefined ||
              storage.getItem(tabsKey()) !== admitted
            )
              return;
            onCommitted(merged);
            const retired = operations
              .filter(
                ({ opId, raw }) =>
                  storage.getItem(`${workspaceOperationPrefix()}${opId}`) ===
                  raw,
              )
              .map(({ opId }) => opId);
            for (const opId of retired) {
              const key = `${workspaceOperationPrefix()}${opId}`;
              removeWorkspaceOperation(opId);
            }
            for (const candidate of loaded.candidates) {
              const current = storage.getItem(candidate.key);
              if (current === candidate.raw) {
                storage.removeItem(candidate.key);
              }
            }
            for (const { id, key, stageId, raw } of documentStages) {
              if (
                merged.documentCandidateStages?.[id] === stageId &&
                storage.getItem(key) === raw
              )
                storage.removeItem(key);
            }
            onRetired(retired, merged);
          };
          cleanup();
          await refreshRecoveryStorage(storage);
        })
        .catch(() => undefined);
    } catch {
      // Storage unavailable/full: tabs still work in-session and journals remain.
    }
  };
  if (storage === globalThis.localStorage) queueCommit(commit);
  else
    void Promise.all(staging)
      .then(() => queueCommit(commit))
      .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Backend persistence: user-added backends survive a reload (URL, label,
// discovered protocol). The same-origin default is NEVER persisted - it is
// re-derived at startup (constructor + discovery), so a stale record can
// never shadow it. Versioned envelope like tabs; corrupt storage means
// "no extra backends", never a startup failure.
// ---------------------------------------------------------------------------

export const BACKENDS_KEY = "dinkster.backends";

/** Per-project backend list; the default project keeps the legacy key. */
export const backendsKey = (): string => scopedStorageKey(BACKENDS_KEY);

/**
 * Canonicalize a backend address so aliases of the same server collide in
 * the duplicate check instead of becoming a second connection. In
 * particular an absolute URL naming THIS origin's root (e.g. the address
 * bar pasted back in) canonicalizes to '' - the same-origin default's base
 * URL - so it can never bypass the "default is never persisted" invariant.
 * Path-prefix backends ('/b2') and absolute URLs with a path stay distinct.
 */
export function canonicalBackendUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const sameOriginRoot =
        url.origin === globalThis.location?.origin &&
        (url.pathname === "" || url.pathname === "/") &&
        !url.search;
      if (sameOriginRoot) return "";
    } catch {
      // Unparseable: leave as typed; discovery will name the failure.
    }
  }
  return trimmed;
}

export interface PersistedBackend {
  readonly baseUrl: string;
  readonly label: string;
  readonly protocol: BackendProtocol;
}

interface PersistedBackends {
  readonly v: 1;
  readonly backends: readonly PersistedBackend[];
}

export function decodePersistedBackends(
  raw: string | null,
): readonly PersistedBackend[] | undefined {
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedBackends>;
    if (parsed.v !== 1 || !Array.isArray(parsed.backends)) return undefined;
    return parsed.backends.filter(
      (b): b is PersistedBackend =>
        typeof b === "object" &&
        b !== null &&
        typeof (b as { baseUrl?: unknown }).baseUrl === "string" &&
        (b as { baseUrl?: unknown }).baseUrl !== "" &&
        typeof (b as { label?: unknown }).label === "string" &&
        (b as { protocol?: unknown }).protocol === "dinkster",
    );
  } catch {
    return undefined;
  }
}

export function readPersistedBackends(scope?: { projectId: string; personId: string }): readonly PersistedBackend[] | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(scopedStorageKey(BACKENDS_KEY, scope)) ?? null;
    return raw === null ? [] : decodePersistedBackends(raw);
  } catch {
    return undefined;
  }
}

export function loadPersistedBackends(): readonly PersistedBackend[] {
  return readPersistedBackends() ?? []; // corrupt/unavailable storage never blocks startup
}

export interface BackendListRebase {
  readonly adds: readonly PersistedBackend[];
  readonly removes: readonly PersistedBackend[];
  readonly keeps: readonly PersistedBackend[];
}

/**
 * Derive one backend-list write as identity-stable operations. Storage events
 * provide both lists: `current` is oldValue and `incoming` is newValue. The
 * caller applies these operations to its LIVE list, so an edit made locally
 * after the other tab started its write is not mistaken for an external
 * removal. A kept identity deliberately retains this tab's runtime Backend.
 */
export function rebaseBackendLists(
  current: readonly PersistedBackend[],
  incoming: readonly PersistedBackend[],
): BackendListRebase {
  const currentIds = new Set(
    current.map((backend) => canonicalBackendUrl(backend.baseUrl)),
  );
  const incomingIds = new Set(
    incoming.map((backend) => canonicalBackendUrl(backend.baseUrl)),
  );
  return {
    adds: incoming.filter(
      (backend) => !currentIds.has(canonicalBackendUrl(backend.baseUrl)),
    ),
    removes: current.filter(
      (backend) => !incomingIds.has(canonicalBackendUrl(backend.baseUrl)),
    ),
    keeps: current.filter((backend) =>
      incomingIds.has(canonicalBackendUrl(backend.baseUrl)),
    ),
  };
}

export function savePersistedBackends(backends: readonly PersistedBackend[]): void {
  try {
    globalThis.localStorage?.setItem(
      backendsKey(),
      JSON.stringify({ v: 1, backends } satisfies PersistedBackends),
    );
  } catch {
    // Storage unavailable/full: backends still work in-session.
  }
}

// ---------------------------------------------------------------------------
// Collab membership persistence: which shared sessions this browser's tabs
// were joined to, so a reload REJOINS instead of silently downgrading the
// tab to a local fork (docs/collaboration.md "Reload rejoin"). Only the
// membership (session id + where it lives + document lineage + tab title)
// persists - the
// authoritative document is the server's; the persisted TAB doc is merely
// the offline fallback when the session is gone or unreachable. Versioned
// envelope like tabs/backends; corrupt storage means "no memberships".
// ---------------------------------------------------------------------------

const COLLAB_SESSIONS_KEY = "dinkster.collabSessions";

/** Memberships describe a project's tabs, so they scope with the project. */
const collabSessionsKey = (): string => scopedStorageKey(COLLAB_SESSIONS_KEY);

export interface PersistedCollabMembership {
  readonly sessionId: string;
  readonly baseUrl: string;
  /**
   * The shared document's lineage = the id of the tab this membership
   * belongs to. Rejoin uses it to bind the membership to its RESTORED tab
   * up front (a membership whose tab was not restored is dropped, never
   * adopted into a fresh appended tab), and explicit close/replace of that
   * tab uses it to kill a still-pending record.
   */
  readonly documentId: string;
  readonly title: string;
}

interface PersistedCollabMemberships {
  readonly v: 1;
  readonly sessions: readonly PersistedCollabMembership[];
}

export function loadPersistedCollabMemberships(): readonly PersistedCollabMembership[] {
  try {
    const raw = globalThis.localStorage?.getItem(collabSessionsKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<PersistedCollabMemberships>;
    if (parsed.v !== 1 || !Array.isArray(parsed.sessions)) return [];
    return parsed.sessions.filter(
      (s): s is PersistedCollabMembership =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as { sessionId?: unknown }).sessionId === "string" &&
        (s as { sessionId: string }).sessionId !== "" &&
        typeof (s as { baseUrl?: unknown }).baseUrl === "string" &&
        typeof (s as { documentId?: unknown }).documentId === "string" &&
        (s as { documentId: string }).documentId !== "" &&
        typeof (s as { title?: unknown }).title === "string",
    );
  } catch {
    return []; // corrupt/unavailable storage never blocks startup
  }
}

export function savePersistedCollabMemberships(
  sessions: readonly PersistedCollabMembership[],
): void {
  try {
    globalThis.localStorage?.setItem(
      collabSessionsKey(),
      JSON.stringify({ v: 1, sessions } satisfies PersistedCollabMemberships),
    );
  } catch {
    // Storage unavailable/full: sessions still work in-session.
  }
}

/** One membership identity: the same sessionId on two backends is two memberships. */
export const collabMembershipKey = (baseUrl: string, sessionId: string): string =>
  `${baseUrl}\n${sessionId}`;

/**
 * Persisted memberships whose rejoin has not resolved (the machine was
 * unreachable). The session may still exist, so the record keeps being
 * written for a later load, and retries in this load when its machine's
 * connection comes back. A record leaves on ANY definite outcome:
 * adoption, confirmed-gone (404), its restored tab missing or closed, or an
 * explicit leave/end/close of the same membership.
 */
export class PendingCollabRejoins {
  private readonly records = new Map<string, PersistedCollabMembership>();
  private stopWatch: (() => void) | undefined;

  hold(record: PersistedCollabMembership): void {
    this.records.set(collabMembershipKey(record.baseUrl, record.sessionId), record);
  }

  release(record: PersistedCollabMembership): void {
    this.records.delete(collabMembershipKey(record.baseUrl, record.sessionId));
  }

  holdsDocument(documentId: string): boolean {
    return [...this.records.values()].some((record) => record.documentId === documentId);
  }

  /** Drops the records bound to a closed tab; true when there were any. */
  releaseDocument(documentId: string): boolean {
    const before = this.records.size;
    for (const [key, record] of this.records)
      if (record.documentId === documentId) this.records.delete(key);
    return this.records.size !== before;
  }

  /** The records no live membership already represents. */
  except(liveKeys: ReadonlySet<string>): PersistedCollabMembership[] {
    return [...this.records].filter(([key]) => !liveKeys.has(key)).map(([, record]) => record);
  }

  /** Calls retry when a machine that holds a pending record reconnects. */
  watch(backends: readonly Pick<Backend, "baseUrl" | "connection">[], retry: () => void): void {
    this.dispose();
    const machines = new Set([...this.records.values()].map((record) => record.baseUrl));
    const stops = backends
      .filter((backend) => machines.has(backend.baseUrl))
      .map((backend) =>
        backend.connection.status.subscribe((status) => {
          if (status === "connected") retry();
        }),
      );
    this.stopWatch = () => {
      for (const stop of stops) stop();
    };
  }

  dispose(): void {
    this.stopWatch?.();
    this.stopWatch = undefined;
  }
}

/**
 * Rejoin refusal: the restored tab a rejoin would replace was closed (or
 * replaced) while the probe/connect was in flight. Deliberately NOT a
 * transient failure - retrying would resurrect a tab the user just closed.
 */
export class CollabRejoinTabGoneError extends Error {
  constructor() {
    super("the restored tab was closed before its shared session could rejoin");
  }
}

/**
 * Join refusal: the session settled closed/error during the join itself (a
 * session_closed frame buffered by the transport replays synchronously at
 * subscription). Definite, not transient - a rejoin hitting this must drop
 * its persisted record rather than retry a session that is gone for everyone.
 */
export class CollabSessionEndedDuringJoinError extends Error {
  constructor() {
    super("the session ended while it was being joined");
  }
}

export type BackendProtocol = "dinkster";

export type WorkerCatalogState =
  | { readonly status: "unsupported" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly workers: readonly WorkerInfo[] }
  | { readonly status: "error"; readonly message: string };

interface BackendBase {
  readonly id: ConnectionId;
  readonly label: string;
  readonly baseUrl: string;
  readonly registry: Signal<SchemaRegistry | undefined>;
  /**
   * Built from the node table this browser kept from the backend's last
   * answer. Only the canvas draws from it, and only until `registry` is held;
   * nothing that needs the backend reads it.
   */
  readonly keptRegistry: Signal<SchemaRegistry | undefined>;
  readonly comfyTranslations: Signal<readonly ComfyTranslation[]>;
  readonly comfyTranslationsUnavailable: Signal<boolean>;
  readonly comfyTranslationsLoading: Signal<boolean>;
  /** Execution locations advertised by the current native server life. */
  readonly workerCatalog: Signal<WorkerCatalogState>;
  readonly templatesEnabled: Signal<boolean>;
  /** Current schema request state for truthful backend-management feedback. */
  readonly schemaState: Signal<
    | { readonly status: "idle" | "loading" | "waiting" | "ready" }
    | {
        readonly status: "error";
        readonly failure: AppFailure;
        readonly reason?: SchemaFailureReason;
      }
  >;
  /**
   * The server's advisory replacement-rule diagnostics.
   * Fetched alongside the registry so the deprecation UX
   * can explain a rule that cannot plan against this environment.
   */
  readonly replacementProblems: Signal<readonly ReplacementProblem[]>;
  /** ComfyUI compatibility nodes omitted from the native catalog, with the
   * server's verbatim advisory reason. */
  readonly compatSkips: Signal<readonly CompatSkip[]>;
  /** Packs whose inference entries degraded (no native sampling worker was
   * live at composition). Always [] when no backend reports the surface. */
  readonly packInferenceUnavailable: Signal<
    readonly PackInferenceUnavailable[]
  >;
  /** Request the latest native advisory snapshot. */
  readonly refreshDiagnostics: () => void;
  readonly scopedClient: RefreshableScopedClient;
  /**
   * The one lookup client for this backend: every field, note, list and
   * button press asks declared lookups through it, so equal calls share one
   * answer. Its partition follows the held schema epoch.
   */
  readonly lookups: LookupClient;
  readonly fileFacts: FileFacts;
  /** Counts changes to what `lookups` holds, so views that show answers rebuild. */
  readonly lookupGeneration: Signal<number>;
  /** Clear remote-choice authority after a schema/server generation change. */
  readonly invalidateRemoteChoices: () => void;
  /**
   * Last /supervisor/status answer (native backends behind a supervisor).
   * undefined = no supervisor known (standalone dinkster-serve or not
   * probed yet). Drives the "Dinkster is starting" shell affordance instead of
   * a connection-failure render (supervisor Ask 1).
   */
  readonly supervisor: Signal<SupervisorStatus | undefined>;
  /**
   * Engine-level composition narration from /api/events
   * (composition_progress; cleared by composition_complete). Covers the
   * direct-to-engine deployment where no supervisor carries progress.
   */
  readonly composition: Signal<SupervisorProgress | undefined>;
  /** Tear down event/status subscriptions on removal. */
  readonly dispose: () => void;
}

/**
 * One backend, whole: connection, ITS schema registry (never merged with
 * other backends' - packs/versions differ per server), and ITS scoped client
 * (remote combos differ per server). Executions carry (connectionId, prompt),
 * so the shared ExecutionStore needs no per-backend partitioning.
 * Connections use the native schema, submission, and event contracts.
 */
export type Backend = BackendBase & {
  readonly protocol: "dinkster";
  readonly connection: DinksterConnection;
};

export interface ProjectPackInstallationReview {
  readonly installation: PackInstallPlan;
  readonly expiresAt: number;
  readonly affectedProjects: readonly LibraryProject[] | null;
  readonly scope: "every-project" | "only-project";
}

export interface ProjectNeedsReview {
  readonly backend: Backend;
  readonly project: LibraryProject;
  readonly needs: ProjectNeeds & { readonly installed: ProjectNeeds["packs"] };
  readonly enable: readonly string[];
  readonly changes: ProjectNeeds["packs"];
  readonly requested?: ProjectNeeds["packs"];
  readonly errors: readonly string[];
  readonly unknownWorkflows: readonly {
    readonly name: string;
    readonly open: () => Promise<boolean>;
  }[];
  readonly current: () => boolean;
  /** Document and project ownership survives an expected registry replacement. */
  readonly owned: () => boolean;
}

/** Metadata availability is reported separately from transport connectivity. */
export function backendConnectionStatus(backend: Backend): ConnectionStatus {
  return backend.connection.status.get();
}

export interface AppLogEntry {
  readonly timestamp: number;
  readonly severity: "info" | "warn" | "error";
  readonly source: string;
  readonly message: string;
}

export const descriptorWithId = <T extends object>(
  id: string,
  descriptor: T,
): T & { readonly id: string } => {
  const copy = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(descriptor),
  );
  return Object.defineProperty(copy, "id", {
    configurable: true,
    enumerable: true,
    value: id,
  }) as T & { readonly id: string };
};

export const readableRegionTemplateLayout = (
  document: WorkflowDocument,
): WorkflowDocument => {
  if (
    !Object.values(document.graphs).some((graph) =>
      Object.values(graph.nodes).some((node) => node.region !== undefined),
    )
  )
    return document;

  const graphViews = Object.fromEntries(
    Object.entries(document.graphs).map(([graphId, graph]) => {
      const nodeIds = Object.keys(graph.nodes);
      const successors = new Map(nodeIds.map((id) => [id, new Set<string>()]));
      const indegree = new Map(nodeIds.map((id) => [id, 0]));
      const connect = (from: string, to: string): void => {
        if (
          from === to ||
          !successors.has(from) ||
          !successors.has(to) ||
          successors.get(from)!.has(to)
        )
          return;
        successors.get(from)!.add(to);
        indegree.set(to, indegree.get(to)! + 1);
      };
      for (const link of Object.values(graph.links)) {
        if (isPortEndpoint(link.from) && isPortEndpoint(link.to))
          connect(link.from.node, link.to.node);
      }
      for (const net of Object.values(graph.nets)) {
        for (const sink of net.sinks) connect(net.source.node, sink.node);
      }

      const ranks = new Map(nodeIds.map((id) => [id, 0]));
      const queue = nodeIds.filter((id) => indegree.get(id) === 0);
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const id = queue[cursor]!;
        for (const next of successors.get(id)!) {
          ranks.set(next, Math.max(ranks.get(next)!, ranks.get(id)! + 1));
          indegree.set(next, indegree.get(next)! - 1);
          if (indegree.get(next) === 0) queue.push(next);
        }
      }

      const previous = document.view.graphs[graphId];
      const hasDependentGeometry =
        Object.keys(graph.reroutes).length > 0 ||
        Object.keys(previous?.reroutes ?? {}).length > 0 ||
        Object.keys(previous?.groups ?? {}).length > 0 ||
        previous?.boundary !== undefined;
      if (queue.length !== nodeIds.length || hasDependentGeometry) {
        return [graphId, previous ?? { nodes: {} }];
      }

      const rows = new Map<number, number>();
      const nodes = Object.fromEntries(
        nodeIds.map((id) => {
          const rank = ranks.get(id)!;
          const row = rows.get(rank) ?? 0;
          rows.set(rank, row + 1);
          return [
            id,
            {
              ...previous?.nodes[id],
              position: { x: 80 + rank * 520, y: 120 + row * 420 },
            },
          ];
        }),
      );
      return [graphId, { ...previous, nodes }];
    }),
  );
  return { ...document, view: { ...document.view, graphs: graphViews } };
};

/** A box off the screen, at a picture's size, for drawing a view that is not shown. */
export function offscreenContainer(width: number, height: number): HTMLDivElement {
  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.left = "-100000px";
  container.style.top = "0";
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
  document.body.append(container);
  return container;
}
