/**
 * The app's built-in collection sources, in the common CollectionSource
 * vocabulary (packs today, execution history alongside; templates/assets
 * arrive with their backend surfaces). Sources are LIVE - each derives a
 * fresh corpus per page request from state the app already holds - and
 * query ranking goes through the shared scorer via localCollectionSource,
 * so searching here behaves exactly like the palette.
 */

import {
  formatByteSize,
  formatDate,
  formatNumber,
  localCollectionSource,
  t,
  type CollectionEntry,
  type CollectionSource,
} from "@dinkster/core";
import {
  HISTORY_STATES,
  type ExecutionState,
  type HistoryPage,
  type HistoryRunRecord,
  type LibraryRecord,
  type TemplateDescriptor,
} from "@dinkster/client";
import {
  BLUEPRINT_LABEL,
  LIBRARY_SCOPE,
  WORKFLOW_LABEL,
  type AppState,
  type Backend,
} from "./app-state.js";
import { activeProjectId } from "./projects.js";
import {
  RemoteTemplateCatalog,
  type RemoteTemplateDescriptor,
} from "./template-catalog.js";
import { packDisplayName } from "./pack-display.js";

const COLLECTION_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
};

function backendCollectionSource(
  source: CollectionSource,
  backend: () => Pick<Backend, "connection"> | undefined,
  scope: () => unknown = activeProjectId,
): CollectionSource {
  return {
    ...source,
    readIdentity: () => {
      const connection = backend()?.connection;
      return {
        owner: connection ?? source,
        key: JSON.stringify([connection?.principalGeneration.get(), scope()]),
      };
    },
    get readRevision() {
      return backend()?.connection.principalGeneration;
    },
  };
}

export const formatCollectionDate = (value: number): string =>
  formatDate(value, {
    ...COLLECTION_DATE_OPTIONS,
    hour: "numeric",
    minute: "2-digit",
  });

export const formatCollectionRowDate = (value: number): string => {
  const date = new Date(value);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? t("collection.date.today", {
        time: formatDate(value, { hour: "numeric", minute: "2-digit" }),
      })
    : formatDate(value, COLLECTION_DATE_OPTIONS);
};

/**
 * Bind a remote page cursor to the backend that minted it. A keyset cursor
 * is only meaningful against the exact server that served the previous
 * page; the library backend follows the ACTIVE tab, so a continuation
 * clicked after a tab switch could otherwise hand backend A's cursor to
 * backend B. Decoding a cursor owned by another backend throws - the
 * browser keeps its loaded items and drops the continuation (its refresh
 * tick re-pages from the new backend) - instead of serving a foreign or
 * mixed-backend page.
 */
const encodeOwnedCursor = (
  owner: string,
  cursor: string | undefined,
): string | undefined =>
  cursor !== undefined ? JSON.stringify([owner, cursor]) : undefined;

const decodeOwnedCursor = (
  owner: string,
  cursor: string | undefined,
): string | undefined => {
  if (cursor === undefined) return undefined;
  const [minted, raw] = JSON.parse(cursor) as [string, string];
  if (minted !== owner)
    throw new Error("collection continuation belongs to another machine");
  return raw;
};

/**
 * Derived-initials fallback for entries without a thumbnail: first letters
 * of the first two words ('Video Helper Suite' -> 'VH'), or the first two
 * characters of a single word. Presentation derivation is deliberately
 * frontend-owned (the backend never synthesizes presentation).
 */
export function initialsOf(title: string): string {
  const parts = title.split(/[\s._-]+/).filter((w) => w.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}

/**
 * Persisted list/grid mode for a collection surface. Each surface passes
 * its own storage key so preference scope is a host decision (the asset
 * picker deliberately shares one global key across all its embeddings).
 */
export type CollectionViewMode = "grid" | "list";

/**
 * Accessing the localStorage GLOBAL can itself throw (storage-blocked or
 * opaque-origin contexts raise SecurityError from the property getter, so
 * the getItem/setItem try/catches below are never reached). An
 * inaccessible store reads as absent.
 */
export function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function readCollectionViewMode(
  storage: Pick<Storage, "getItem"> | undefined,
  key: string,
  fallback: CollectionViewMode,
): CollectionViewMode {
  try {
    const value = storage?.getItem(key);
    return value === "grid" || value === "list" ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writeCollectionViewMode(
  storage: Pick<Storage, "setItem"> | undefined,
  key: string,
  mode: CollectionViewMode,
): void {
  try {
    storage?.setItem(key, mode);
  } catch {
    /* storage is optional */
  }
}

export { formatByteSize } from "@dinkster/core";

/**
 * Installed packs of the ACTIVE tab's backend: the packs table joined with
 * per-pack node counts from the schema table. Thumbnails ride the digest
 * ETag-cached icon endpoint (descriptor presence is the only fetch signal).
 */
export function packsSource(app: AppState): CollectionSource {
  const backend = () => {
    const tab = app.tabs.get().find((t) => t.id === app.activeTabId.get());
    return tab ? app.backendForTab(tab) : app.backends.get()[0];
  };
  return backendCollectionSource(
    localCollectionSource({
      id: "packs",
      label: t("collection.packs"),
      fieldsOf: (entry) => [
        { text: entry.title, weight: 3 },
        { text: entry.id, weight: 1 },
      ],
      corpus: (): CollectionEntry[] => {
        const current = backend();
        const reg = current?.registry.get();
        if (!reg?.packs) return [];
        const nodeCounts = new Map<string, number>();
        for (const s of reg.schemas.values()) {
          const pack = s.pack ?? "core";
          nodeCounts.set(pack, (nodeCounts.get(pack) ?? 0) + 1);
        }
        const entries: CollectionEntry[] = [];
        for (const [packId, info] of reg.packs) {
          const count = nodeCounts.get(packId) ?? 0;
          if (count === 0) continue;
          const assetCount = info.assets?.length ?? 0;
          entries.push({
            id: packId,
            title: packDisplayName(packId, info.displayName),
            diagnostics: JSON.stringify(
              { ...info, packId, backend: current?.label },
              null,
              2,
            ),
            ...(info.icon !== undefined && current !== undefined
              ? {
                  thumbRender: async (signal?: AbortSignal) => {
                    if (signal === undefined)
                      throw new Error("Pack preview request unavailable");
                    const blob = await current.connection.fetchPackIcon(
                      packId,
                      signal,
                    );
                    signal.throwIfAborted();
                    const url = URL.createObjectURL(blob);
                    signal.addEventListener(
                      "abort",
                      () => URL.revokeObjectURL(url),
                      { once: true },
                    );
                    return url;
                  },
                }
              : {}),
            details: [
              { label: t("collection.fact.nodes"), text: String(count) },
              ...(assetCount > 0
                ? [{ label: t("collection.fact.assets"), text: String(assetCount) }]
                : []),
              ...(info.assets ?? []).map((asset) => ({
                label: t("collection.fact.asset", { name: asset.name }),
                text: [
                  asset.kind,
                  asset.size !== undefined
                    ? formatByteSize(asset.size)
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(" - "),
              })),
              ...(info.version !== undefined
                ? [{ label: t("collection.fact.version"), text: info.version }]
                : []),
              ...(info.publisher !== undefined
                ? [{ label: t("collection.fact.publisher"), text: info.publisher }]
                : []),
            ],
          });
        }
        return entries.sort((a, b) => a.title.localeCompare(b.title));
      },
    }),
    backend,
  );
}

/** Resolve template pack-local asset ids for display, preserving dangling ids defensively. */
export function templateAssetLines(
  descriptor: TemplateDescriptor,
  backend: Pick<TemplateCollectionBackend, "registry"> | undefined,
): string[] {
  const assets =
    backend?.registry.get()?.packs?.get(descriptor.pack)?.assets ?? [];
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  return (descriptor.assets ?? []).map((id) => {
    const asset = byId.get(id);
    if (!asset) return id;
    return [
      asset.name,
      asset.kind,
      asset.size !== undefined ? formatByteSize(asset.size) : undefined,
    ]
      .filter(Boolean)
      .join(" - ");
  });
}

export type TemplateCollectionRef = (
  | {
      readonly kind: "local";
      readonly pack: string;
      readonly id: string;
      readonly template: TemplateDescriptor;
    }
  | { readonly kind: "remote"; readonly template: RemoteTemplateDescriptor }
) & {
  readonly packDisplayName?: string;
  readonly models: readonly {
    readonly name: string;
    readonly here: boolean;
    readonly size?: number;
  }[];
};

/** A template's model family group: its declared family, else "No models" or "Other" by whether it needs models. */
export const templateFamily = (
  ref: TemplateCollectionRef,
  message: (key: string) => string,
): string =>
  ref.template.family ??
  message(
    ref.models.length === 0
      ? "templatesPage.noModels"
      : "templateGallery.family.other",
  );

/** Family groups in display order: alphabetical, with "No models" last. */
export const sortTemplateFamilies = (
  families: Iterable<string>,
  message: (key: string) => string,
): string[] => {
  const none = message("templatesPage.noModels");
  return [...new Set(families)].sort((a, b) =>
    a === none ? 1 : b === none ? -1 : a.localeCompare(b),
  );
};

export type TemplateCollectionBackend = Pick<
  Extract<Backend, { protocol: "dinkster" }>,
  "id" | "label" | "connection"
> & {
  readonly registry: Pick<Backend["registry"], "get">;
};

const allLocalTemplates = async (
  backend: TemplateCollectionBackend,
): Promise<readonly TemplateDescriptor[]> => {
  const templates: TemplateDescriptor[] = [];
  let cursor: string | undefined;
  do {
    const page = await backend.connection.api.catalog.templates({
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    });
    templates.push(...page.templates);
    cursor = page.cursor;
  } while (cursor !== undefined);
  return templates;
};

const templateModels = (
  template: TemplateDescriptor,
  backend: TemplateCollectionBackend,
): readonly string[] => [
  ...new Set([
    ...(template.models ?? []),
    ...(template.assets ?? []).map(
      (id) =>
        backend.registry
          .get()
          ?.packs?.get(template.pack)
          ?.assets?.find((asset) => asset.id === id)?.name ?? id,
    ),
  ]),
];

export const normalizeTemplateSearch = (value: string): string =>
  value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export function templatesSource(
  app: AppState,
  resolveBackend = () => app.libraryBackend(),
): CollectionSource {
  return templateCollectionSource(resolveBackend, () =>
    app.settings
      .list()
      .some((setting) => setting.id === "templates.registryUrl")
      ? app.settings.get<string>("templates.registryUrl")
      : "",
  );
}

/** The same collection can be read from Projects without constructing an editor. */
export function templateCollectionSource(
  resolveBackend: () => TemplateCollectionBackend | undefined,
  registryUrl: () => string,
): CollectionSource {
  return backendCollectionSource(
    {
      id: "templates",
      label: t("collection.templates"),
      filters: [
        {
          id: "pack",
          label: t("collection.packs"),
          options: () =>
            [...(resolveBackend()?.registry.get()?.packs ?? new Map())]
              .map(([value, info]) => ({ value, label: info.displayName }))
              .sort((a, b) => a.label.localeCompare(b.label)),
        },
      ],
      page: async (req) => {
        const backend = resolveBackend();
        if (!backend) return { items: [], total: 0 };
        const rawOffset = decodeOwnedCursor(backend.id, req.cursor);
        const offset = rawOffset === undefined ? 0 : Number(rawOffset);
        if (!Number.isSafeInteger(offset) || offset < 0)
          throw new Error("invalid template continuation");
        const pack = req.filters?.["pack"];
        const catalog = new RemoteTemplateCatalog(registryUrl());
        const [local, remote, packNames] = await Promise.all([
          allLocalTemplates(backend),
          catalog.list(),
          catalog.listPackNames(),
        ]);
        const query = normalizeTemplateSearch(req.query.trim());
        const templates = [
          ...local.map((template) => ({
            template,
            ref: {
              kind: "local" as const,
              pack: template.pack,
              id: template.id,
              template,
            },
          })),
          ...remote.map((template) => ({
            template,
            ref: { kind: "remote" as const, template },
          })),
        ].filter(
          ({ template }) =>
            (pack === undefined || pack === "" || template.pack === pack) &&
            (query === "" ||
              [
                template.id,
                template.name,
                template.description ?? "",
                template.family ?? "",
                ...(template.tags ?? []),
              ].some((value) =>
                normalizeTemplateSearch(value).includes(query),
              )),
        );
        const modelNames = [
          ...new Set(
            templates.flatMap(({ template }) =>
              templateModels(template, backend),
            ),
          ),
        ];
        const matches =
          modelNames.length > 0
            ? await backend.connection.guessAssets(modelNames)
            : [];
        const held = new Map(
          matches.map((match) => [
            match.query,
            match.candidates.some((candidate) => candidate.held),
          ]),
        );
        const nextOffset = offset + req.limit;
        const nextCursor = encodeOwnedCursor(
          backend.id,
          nextOffset < templates.length ? String(nextOffset) : undefined,
        );
        return {
          owner: backend.id,
          total: templates.length,
          ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
          items: templates
            .slice(offset, nextOffset)
            .map(({ template, ref }) => {
              const models = templateModels(template, backend);
              const installedName = backend.registry.get()?.packs?.get(template.pack)?.displayName;
              const packName =
                ref.kind === "local"
                  ? installedName ?? packNames.get(template.pack)
                  : packNames.get(template.pack) ?? installedName;
              const assets =
                backend.registry.get()?.packs?.get(template.pack)?.assets ?? [];
              const declared = assets.filter((asset) =>
                template.assets?.includes(asset.id),
              );
              const remoteTemplate =
                ref.kind === "remote" ? ref.template : undefined;
              const thumbUrl =
                remoteTemplate === undefined
                  ? undefined
                  : catalog.thumbnailUrl(remoteTemplate);
              return {
                id:
                  ref.kind === "remote"
                    ? `remote/${template.pack}/${remoteTemplate!.version}/${template.id}`
                    : `${template.pack}/${template.id}`,
                owner: backend.id,
                title: template.name,
                ...(template.description === undefined
                  ? {}
                  : { description: template.description }),
                ...(packName === undefined
                  ? {}
                  : { subtitle: t("collection.fromPack", { pack: packName }) }),
                badges: template.tags ?? [],
                diagnostics: JSON.stringify(
                  { ...template, backend: backend.label },
                  null,
                  2,
                ),
                ...(thumbUrl === undefined ? {} : { thumbUrl }),
                ...(remoteTemplate === undefined &&
                template.thumbnail !== undefined
                  ? {
                      thumbRender: async (signal?: AbortSignal) => {
                        if (signal === undefined)
                          throw new Error(
                            "Template preview request unavailable",
                          );
                        const blob =
                          await backend.connection.fetchTemplateThumbnail(
                            template.pack,
                            template.id,
                            signal,
                          );
                        signal.throwIfAborted();
                        const url = URL.createObjectURL(blob);
                        signal.addEventListener(
                          "abort",
                          () => URL.revokeObjectURL(url),
                          { once: true },
                        );
                        return url;
                      },
                    }
                  : {}),
                details: [
                  ...(template.family !== undefined
                    ? [{ label: t("collection.fact.family"), text: template.family }]
                    : []),
                  ...(remoteTemplate !== undefined
                    ? [{ label: t("collection.fact.version"), text: remoteTemplate.version }]
                    : []),
                  ...templateAssetLines(template, backend).map((text) => ({
                    label: t("collection.fact.requires"),
                    text,
                  })),
                  ...models.map((model) => ({
                    label: t(held.get(model) ? "collection.fact.modelReady" : "collection.fact.modelMissing"),
                    text: model,
                  })),
                ],
                actions: [{ id: "open", label: t("collection.openTemplate") }],
                ref: {
                  ...ref,
                  ...(packName === undefined
                    ? {}
                    : { packDisplayName: packName }),
                  models: models.map((name) => {
                    const size = declared.find(
                      (asset) => asset.name === name,
                    )?.size;
                    return {
                      name,
                      here: held.get(name) === true,
                      ...(size === undefined ? {} : { size }),
                    };
                  }),
                } satisfies TemplateCollectionRef,
              };
            }),
        };
      },
    },
    resolveBackend,
    () => [activeProjectId(), registryUrl()],
  );
}

/** Text-first display of one saved-workflow record. */
const workflowEntry = (
  r: LibraryRecord,
  backend: Backend,
): CollectionEntry => ({
  id: r.id,
  owner: backend.id,
  title: r.name,
  kind: t("collection.workflowKind"),
  subtitle: t("collection.modified", { date: formatCollectionRowDate(r.modified * 1000) }),
  badges: r.labels.filter((l) => l !== WORKFLOW_LABEL),
  diagnostics: JSON.stringify({ ...r, backend: backend.label }, null, 2),
  details: [
    ...(r.folder !== undefined ? [{ label: t("collection.fact.folder"), text: r.folder }] : []),
  ],
  // 'copy-link' puts a shareable dinkster:// link on the clipboard; the
  // desktop shell opens such links into the right project and workflow.
  actions: [{ id: "copy-link", label: t("collection.copyLink") }],
});

/**
 * Saved workflows from the active backend's scoped library - the first
 * REMOTE source: the server owns query ranking and keyset paging
 * (cursor bound to its query by contract), this side never filters a
 * loaded page. A V1 backend has no library surface; the source renders
 * its text-first empty state.
 */
export function workflowsSource(
  app: AppState,
  backendForPage = () => app.libraryBackend(),
  project?: string,
): CollectionSource {
  return backendCollectionSource(
    {
      id: "workflows",
      label: t("collection.workflows"),
      page: async (req) => {
        const backend = backendForPage();
        if (!backend) return { items: [], total: 0 };
        const cursor = decodeOwnedCursor(backend.id, req.cursor);
        const page = await backend.connection.listLibrary({
          scope: LIBRARY_SCOPE,
          query: req.query,
          label: WORKFLOW_LABEL,
          limit: req.limit,
          project: project ?? activeProjectId(),
          ...(cursor !== undefined ? { cursor } : {}),
        });
        const nextCursor = encodeOwnedCursor(backend.id, page.cursor);
        return {
          owner: backend.id,
          items: page.records.map((r) => workflowEntry(r, backend)),
          ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
        };
      },
    },
    backendForPage,
    () => project ?? activeProjectId(),
  );
}

/** One saved blueprint of this project; pack blueprints are not listed here. */
const blueprintEntry = (
  r: LibraryRecord,
  backend: Backend,
): CollectionEntry => ({
  id: r.id,
  owner: backend.id,
  title: r.name,
  subtitle: t("collection.modified", { date: formatCollectionRowDate(r.modified * 1000) }),
  actions: [
    { id: "rename", label: t("collection.rename"), icon: "pencil" },
    { id: "remove", label: t("collection.remove"), icon: "trash-2" },
  ],
});

/** The open project's saved blueprints, newest first, paged by the engine like Workflows. */
export function blueprintsSource(app: AppState): CollectionSource {
  return backendCollectionSource(
    {
      id: "blueprints",
      label: t("collection.blueprints"),
      page: async (req) => {
        const backend = app.libraryBackend();
        if (!backend) return { items: [], total: 0 };
        const cursor = decodeOwnedCursor(backend.id, req.cursor);
        const page = await backend.connection.listLibrary({
          scope: LIBRARY_SCOPE,
          query: req.query,
          label: BLUEPRINT_LABEL,
          project: activeProjectId(),
          limit: req.limit,
          ...(cursor !== undefined ? { cursor } : {}),
        });
        const nextCursor = encodeOwnedCursor(backend.id, page.cursor);
        return {
          owner: backend.id,
          items: page.records.map((r) => blueprintEntry(r, backend)),
          ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
        };
      },
    },
    () => app.libraryBackend(),
  );
}

const timeText = (epoch: number): string => formatCollectionDate(epoch * 1000);
const localTimeText = (epoch: number): string => formatCollectionDate(epoch);
/** Text-first display of one durable run record. */
const runEntry = (
  r: HistoryRunRecord,
  backend: Pick<Backend, "id" | "label">,
): CollectionEntry => ({
  id: r.runId,
  ref: r,
  owner: backend.id,
  title: r.workflowName ?? t(`collection.runTitle.${r.state}`),
  subtitle: t(`collection.runSubtitle.${r.state}`, { date: formatCollectionRowDate(r.finishedAt * 1000) }),
  diagnostics: JSON.stringify({ ...r, backend: backend.label }, null, 2),
  details: [
    { label: t("collection.fact.state"), text: t(`collection.runState.${r.state}`) },
    ...(r.startedAt !== undefined
      ? [{ label: t("collection.fact.started"), text: timeText(r.startedAt) }]
      : []),
    ...(r.startedAt === undefined
      ? []
      : [
          {
            label: t("collection.fact.duration"),
            text: formatNumber(Math.max(0, r.finishedAt - r.startedAt), {
              style: "unit",
              unit: "second",
              unitDisplay: "narrow",
            }),
          },
        ]),
    {
      label: t("collection.fact.nodes"),
      text: t("runs.chosen.nodesText", { ran: r.executed, cached: r.cached }),
    },
  ],
  actions: [
    // Resubmission is a fresh submission of the exact producing document
    // through the normal compile/queue pipeline - never a resume. Only
    // stamped records can offer it: without sourceDocument there is
    // nothing to resubmit.
    ...(r.state === "interrupted" && r.sourceDocument !== undefined
      ? [{ id: "resubmit", label: t("collection.resubmit") }]
      : []),
    ...(r.sourceDocument !== undefined
      ? [{ id: "open", label: t("collection.openWorkflow") }]
      : []),
    { id: "delete", label: t("collection.deleteRecord") },
  ],
});

export interface RunHistoryRow {
  /** Most recent record; the durable API orders records newest-first. */
  readonly latest: HistoryRunRecord;
  /** Newest-first and consecutive, matching the history chronology. */
  readonly members: readonly HistoryRunRecord[];
  /** Stable while newer members join: the oldest member anchors the row. */
  readonly id: string;
}

/** The durable record stays attached to grouped rows without loading job outputs. */
export const historyRunOfEntry = (
  entry: CollectionEntry,
): HistoryRunRecord | undefined =>
  typeof entry.ref === "object" && entry.ref !== null && "runId" in entry.ref
    ? (entry.ref as HistoryRunRecord)
    : undefined;

/** Resolve the durable run id carried through a synthetic grouped row. */
export const runIdOfEntry = (entry: CollectionEntry): string =>
  historyRunOfEntry(entry)?.runId ?? entry.id;

const noOpIdentity = (record: HistoryRunRecord): string | undefined =>
  record.state === "completed" && record.executed === 0 && record.cached > 0
    ? record.sourceDocument
    : undefined;

/**
 * Collapse consecutive successful all-cached runs of the exact same
 * submitted workflow document revision. sourceDocument is the strongest
 * stable identity retained by durable history: it is a content digest of
 * the producing document. Execution targets are not persisted, so this is
 * deliberately document identity rather than a claim of execution identity.
 * Unstamped records cannot be compared safely and remain individual.
 *
 * Input and member order are newest-first, exactly as /api/history serves
 * them. Any non-no-op record (including failed and cancelled records)
 * closes the current group, so chronology and terminal-state boundaries
 * cannot be crossed.
 */
export function groupNoOpHistoryRuns(
  records: readonly HistoryRunRecord[],
): readonly RunHistoryRow[] {
  const rows: RunHistoryRow[] = [];
  for (const record of records) {
    const identity = noOpIdentity(record);
    const previous = rows.at(-1);
    const previousIdentity =
      previous === undefined ? undefined : noOpIdentity(previous.latest);
    if (
      previous !== undefined &&
      identity !== undefined &&
      identity === previousIdentity
    ) {
      const members = [...previous.members, record];
      rows[rows.length - 1] = {
        latest: previous.latest,
        members,
        id: `noop:${identity}:${record.runId}`,
      };
    } else {
      rows.push({ latest: record, members: [record], id: record.runId });
    }
  }
  return rows;
}

const runRowEntry = (
  row: RunHistoryRow,
  backend: Pick<Backend, "id" | "label">,
): CollectionEntry => {
  const latest = runEntry(row.latest, backend);
  if (row.members.length === 1) return latest;
  return {
    ...latest,
    id: row.id,
    subtitle: t("collection.groupedRunSubtitle", { date: formatCollectionRowDate(row.latest.finishedAt * 1000), count: row.members.length }),
    diagnostics: JSON.stringify(
      { ...row.latest, groupedRuns: row.members, backend: backend.label },
      null,
      2,
    ),
    details: [
      ...(latest.details ?? []),
      { label: t("collection.fact.groupedRuns"), text: String(row.members.length) },
    ],
    children: row.members.map((member) => runEntry(member, backend)),
  };
};

/**
 * Map the search box onto the server's EXACT-match filter vocabulary -
 * /api/history has no free-text search, and faking one by filtering a
 * loaded page is exactly the bug the collection contract bans. A query
 * that unambiguously prefixes a terminal state filters on it; a full
 * blake3 digest filters on sourceDocument; anything else matches nothing.
 */
export const runsFilterOf = (
  query: string,
): { state?: string; sourceDocument?: string } | undefined => {
  const q = query.trim().toLowerCase();
  if (q === "") return {};
  if (/^blake3:[0-9a-f]{64}$/.test(q)) return { sourceDocument: q };
  const states = HISTORY_STATES.filter((s) => s.startsWith(q));
  return states.length === 1 ? { state: states[0]! } : undefined;
};

/**
 * Durable terminal runs from the active backend's persistent history -
 * remote, newest-finished first, server-owned keyset paging (cursor bound
 * to its query by contract). Entry click selects (details + actions);
 * the 'open' action reopens the exact producing workflow via
 * sourceDocument (stamped runs only), and 'delete' removes the RECORD
 * only (asset bytes and library records are never touched, by contract).
 * Actions are explicit because click-as-activation would make delete
 * unreachable: selecting an entry would open a tab and close the panel.
 */
export function runsSource(app: AppState, workflowLineage?: () => string | undefined): CollectionSource {
  return backendCollectionSource(
    {
      id: "runs",
      label: t("collection.runs"),
      page: async (req) => {
        const backend = app.libraryBackend();
        if (!backend)
          return { items: [], total: 0, disabledActions: ["clear"] };
        const lineage = workflowLineage?.();
        if (workflowLineage && lineage === undefined)
          return { items: [], total: 0, disabledActions: ["clear"] };
        const workflow = lineage === undefined ? {} : { project: activeProjectId(), workflowLineage: lineage };
        const cursorOwner = lineage === undefined ? backend.id : JSON.stringify([backend.id, workflow]);
        const cursor = decodeOwnedCursor(cursorOwner, req.cursor);
        const filter = runsFilterOf(req.query);
        const listing: Promise<HistoryPage> =
          filter === undefined
            ? Promise.resolve({ records: [] })
            : backend.connection.listHistory({
                scope: LIBRARY_SCOPE,
                ...workflow,
                ...filter,
                limit: req.limit,
                ...(cursor !== undefined ? { cursor } : {}),
              });
        // A query or continuation can hide every row without emptying the backend.
        const corpus =
          req.query.trim() === "" && cursor === undefined
            ? listing
            : backend.connection.listHistory({
                scope: LIBRARY_SCOPE,
                ...workflow,
                limit: 1,
              });
        const [page, unfiltered] = await Promise.all([listing, corpus]);
        const nextCursor = encodeOwnedCursor(cursorOwner, page.cursor);
        // Keep current-session rows (including unstamped runs) in their live
        // view, without repeating them when durable publication catches up.
        const tab = lineage === undefined ? undefined : app.tabs.get().find(tab => tab.store.doc.lineage === lineage);
        const live = tab === undefined ? [] : app.executionsForTab(tab).filter(execution =>
          !app.hiddenHistoryExecutions.get().has(execution.key) &&
          execution.status !== "running" && execution.status !== "queued");
        const records = lineage === undefined ? page.records : page.records.filter(record =>
          !live.some(execution => execution.ref.connection === backend.id && execution.jobRef === record.jobRef));
        return {
          owner: backend.id,
          disabledActions: unfiltered.records.length === 0 ? ["clear"] : [],
          items: groupNoOpHistoryRuns(records).map((row) =>
            runRowEntry(row, backend),
          ),
          ...(filter === undefined ? { total: 0 } : {}),
          ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
        };
      },
    },
    () => app.libraryBackend(),
    () => [activeProjectId(), workflowLineage?.()],
  );
}

/**
 * Execution history from the shared store (newest first, all backends).
 * Entry ids are execution keys, so a collection click can open the frozen
 * view through app.openExecutionView.
 */
export function historySource(app: AppState): CollectionSource {
  return localCollectionSource({
    id: "history",
    label: t("collection.history"),
    corpus: (): CollectionEntry[] =>
      app.executionList().map((exec) => {
        // `queued` is a claim the store cannot back for an entry admitted
        // from mid-run chatter, so such an entry is labeled truthfully
        // until a run start confirms it.
        const statusText =
          exec.status === "queued" && app.store.isUnconfirmed(exec.ref)
            ? "unconfirmed"
            : exec.status;
        return {
          id: exec.key,
          title: app.tabTitleFor(exec.ref),
          subtitle: t(`collection.runSubtitle.${statusText === "error" ? "failed" : statusText}`, { date: formatCollectionRowDate(exec.queuedAt) }),
          diagnostics: JSON.stringify(
            {
              ...exec,
              artifact:
                exec.artifact === undefined
                  ? undefined
                  : {
                      scope: exec.artifact.scope,
                      lineage: exec.artifact.snapshot.lineage,
                    },
            },
            null,
            2,
          ),
          details: [
            {
              label: t("collection.fact.state"),
              text: t(`collection.runState.${statusText === "error" ? "failed" : statusText}`),
            },
            ...(exec.startedAt !== undefined
              ? [{ label: t("collection.fact.started"), text: localTimeText(exec.startedAt) }]
              : []),
            ...(exec.startedAt === undefined || exec.endedAt === undefined
              ? []
              : [
                  {
                    label: t("collection.fact.duration"),
                    text: formatNumber(
                      Math.max(0, (exec.endedAt - exec.startedAt) / 1000),
                      { style: "unit", unit: "second", unitDisplay: "narrow" },
                    ),
                  },
                ]),
            ...(Object.values(exec.nodes).some(
              (node) => node.state === "done" || node.state === "cached",
            )
              ? [
                  {
                    label: t("collection.fact.nodes"),
                    text: t("runs.chosen.nodesText", {
                      ran: Object.values(exec.nodes).filter(
                        (node) => node.state === "done",
                      ).length,
                      cached: Object.values(exec.nodes).filter(
                        (node) => node.state === "cached",
                      ).length,
                    }),
                  },
                ]
              : []),
          ],
        };
      }),
  });
}
