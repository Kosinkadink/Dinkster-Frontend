/**
 * The models of every enabled model folder, merged into logical models with
 * their versions, plus the downloads in progress, as the Assets panel's
 * Models kind lists them.
 */

import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  untrack,
} from "solid-js";
import {
  classifyLibraryChange,
  type DinksterConnection,
  type ModelDownloadJob,
  type ModelSettingsState,
  type MountDescriptor,
} from "@dinkster/client";
import {
  formatByteProgress,
  formatByteSize,
  type ReadonlySignal,
} from "@dinkster/core";
import {
  createPageLoad,
  retainedPageRead,
  PageLoadError,
  type ProductModel,
} from "@dinkster/ui";
import { useAppMessage } from "../locale.js";
import { mountAssetSource } from "./mountAssetSource.js";
import { localMountScanAdapter } from "./local-mount-logical-model.js";
import { ingestLogicalModels } from "./logical-model-merge.js";
import {
  logicalModelVariantName,
  modelOtherNames,
  modelVersionName,
} from "./logical-model-collection-source.js";
import { committableAssetRef } from "./helpers.js";
import type { LogicalModel, LogicalModelVariant } from "./logical-model.js";
import type { AssetBrowserItem, AssetSourceAdapter } from "./types.js";
import { FolderPath } from "../FolderPath.js";
import { useSignal } from "../solid-adapter.js";
import { pageLoadFailure } from "../request-failure.js";
import {
  invalidateModelSettingsStore,
  invalidateMountsStore,
  watchStoreTargetKey,
} from "../data-invalidation.js";
import {
  engineModelSettingsRead,
  engineMountsListRead,
} from "../engine-reads.js";

export interface ModelInventoryOptions {
  readonly connection: () => DinksterConnection;
  readonly downloadJobs?: () =>
    | ReadonlySignal<readonly ModelDownloadJob[]>
    | undefined;
  /** The model folder the rows are narrowed to; '' for every folder. */
  readonly folder: () => string;
  /** Optional single model kind to fetch (e.g. 'model/diffusion'); omitted fetches all model kinds. */
  readonly kind?: () => string | undefined;
  /** Runs when the connection or its principal changes, before the first load. */
  readonly onReset?: () => void;
}

async function groupLogicalModels(
  collected: readonly AssetBrowserItem[],
  kind: string | undefined,
  signal?: AbortSignal,
): Promise<readonly LogicalModel[]> {
  const byKind = new Map<string, AssetBrowserItem[]>();
  for (const item of collected) {
    if (!item.kind?.startsWith("model/")) continue;
    if (kind && kind !== "" && item.kind !== kind) continue;
    const bucket = byKind.get(item.kind);
    if (bucket) bucket.push(item);
    else byKind.set(item.kind, [item]);
  }
  const adapters = await Promise.all(
    [...byKind.entries()].map(([value, kindItems]) => {
      const inMemory: AssetSourceAdapter = {
        id: `models:${value}`,
        label: value,
        sourceLabel: value,
        capabilities: {
          folders: false,
          query: false,
          kindFilter: false,
          thumbnails: false,
          actions: false,
        },
        page: async () => ({ items: kindItems }),
      };
      return localMountScanAdapter(
        [inMemory],
        value,
        [],
        signal === undefined ? {} : { signal },
      );
    }),
  );
  return adapters.flatMap((adapter) => ingestLogicalModels([adapter]).models);
}

async function loadModelFiles(
  connection: DinksterConnection,
  settings: ModelSettingsState,
  mounts: readonly MountDescriptor[],
  kind?: string,
  signal?: AbortSignal,
  onProgress?: (partial: {
    readonly items: readonly AssetBrowserItem[];
    readonly models: readonly LogicalModel[];
    readonly failedSources: ReadonlySet<string>;
    readonly sourceCount: number;
  }) => void,
) {
  const allowed = new Set(
    settings.locations
      .filter((location) => location.enabled)
      .flatMap((location) => location.mounts),
  );
  const candidates = mounts
    .filter(
      (mount) =>
        allowed.has(mount.id) &&
        (mount.state === "ready" || mount.state === "scanning"),
    )
    .filter((mount) => mount.state !== "ready" || mount.entryCount !== 0)
    .filter((mount) => {
      if (mount.state !== "ready" || mount.kinds === undefined) return true;
      if (kind !== undefined && kind !== "") return mount.kinds.includes(kind);
      return mount.kinds.some((entryKind) => entryKind.startsWith("model/"));
    });
  if (candidates.length === 0) {
    return {
      items: [] as readonly AssetBrowserItem[],
      models: [] as readonly LogicalModel[],
      failedSources: new Set<string>(),
      sourceCount: 0,
    };
  }
  const failedSources = new Set<string>();
  const collected: AssetBrowserItem[] = [];
  const queryKind = kind && kind !== "" ? kind : "model/*";
  const publishProgress = async (snapshot: readonly AssetBrowserItem[]) => {
    if (!onProgress || signal?.aborted || snapshot.length === 0) return;
    const partialModels = await groupLogicalModels(snapshot, kind, signal);
    if (!signal?.aborted) {
      onProgress({
        items: snapshot,
        models: partialModels,
        failedSources: new Set(failedSources),
        sourceCount: candidates.length,
      });
    }
  };
  let fetchedAllMounts = false;
  try {
    const singleMountId =
      candidates.length === 1 ? candidates[0]!.id : undefined;
    const queryMountIds =
      singleMountId === undefined && candidates.length <= 64
        ? candidates.map((mount) => mount.id)
        : undefined;
    const source = mountAssetSource(
      connection,
      singleMountId ?? queryMountIds ?? [],
    );
    let cursor: string | undefined;
    do {
      signal?.throwIfAborted();
      const page =
        singleMountId !== undefined
          ? await source.page({
              query: "",
              kind: queryKind,
              recursive: true,
              limit: 500,
              ...(signal === undefined ? {} : { signal }),
              ...(cursor ? { cursor } : {}),
            })
          : await (async () => {
              const raw = await connection.listMountEntries(undefined, {
                ...(queryMountIds !== undefined
                  ? { mountIds: queryMountIds }
                  : {}),
                kind: queryKind,
                recursive: true,
                limit: 500,
                ...(signal === undefined ? {} : { signal }),
                ...(cursor ? { cursor } : {}),
              });
              const items: AssetBrowserItem[] = [];
              for (const entry of raw.entries) {
                const parts = entry.virtualPath.split("/");
                const root =
                  parts[0] === "mounts" && parts[1] ? parts[1] : undefined;
                if (root === undefined || !allowed.has(root)) continue;
                items.push({
                  id: `mount:${root}:${entry.virtualPath}`,
                  name: entry.name,
                  digest: entry.digest,
                  size: entry.size,
                  mediaType: entry.mediaType,
                  ...(entry.kind ? { kind: entry.kind } : {}),
                  virtualPath: entry.virtualPath,
                  ...(entry.modifiedAt !== undefined
                    ? { modifiedAt: entry.modifiedAt }
                    : {}),
                  source: {
                    id: `mount:${root}`,
                    label: root,
                    path: entry.virtualPath,
                  },
                  rawRef: entry,
                });
              }
              return { items, ...(raw.cursor ? { cursor: raw.cursor } : {}) };
            })();
      collected.push(...page.items);
      cursor = page.cursor;
      if (cursor !== undefined) await publishProgress([...collected]);
    } while (cursor !== undefined);
    fetchedAllMounts = true;
  } catch {
    signal?.throwIfAborted();
    collected.length = 0;
  }
  if (!fetchedAllMounts) {
    const sources = candidates.map((mount) =>
      mountAssetSource(connection, mount.id),
    );
    const pending = sources.entries();
    const perSource: AssetBrowserItem[][] = [];
    const collectPerSourceSnapshot = () => {
      const snapshot: AssetBrowserItem[] = [];
      for (const chunk of perSource) if (chunk) snapshot.push(...chunk);
      return snapshot;
    };
    await Promise.all(
      Array.from({ length: Math.min(4, sources.length) }, async () => {
        for (const [index, source] of pending) {
          const items: AssetBrowserItem[] = [];
          perSource[index] = items;
          let cursor: string | undefined;
          try {
            do {
              signal?.throwIfAborted();
              const page = await source.page({
                query: "",
                ...(kind && kind !== "" ? { kind } : {}),
                recursive: true,
                limit: 500,
                ...(signal === undefined ? {} : { signal }),
                ...(cursor ? { cursor } : {}),
              });
              items.push(...page.items);
              cursor = page.cursor;
              if (cursor !== undefined)
                await publishProgress(collectPerSourceSnapshot());
            } while (cursor !== undefined);
          } catch {
            signal?.throwIfAborted();
            failedSources.add(source.id);
          }
          await publishProgress(collectPerSourceSnapshot());
        }
      }),
    );
    for (const chunk of perSource) if (chunk) collected.push(...chunk);
  }
  const models = await groupLogicalModels(collected, kind, signal);
  return {
    items: collected,
    models,
    failedSources,
    sourceCount: candidates.length,
  };
}

/** The first installed version in a model field's unfiltered quick list. */
export async function firstModelFile(
  connection: DinksterConnection,
  kind: string,
) {
  const [settings, mounts] = await Promise.all([
    engineModelSettingsRead(connection)(),
    engineMountsListRead(connection)(),
  ]);
  const { items, models } = await loadModelFiles(
    connection,
    settings,
    mounts,
    kind,
  );
  for (const model of models
    .filter((model) => model.kind === kind)
    .sort((left, right) => left.displayName.localeCompare(right.displayName))) {
    for (const variant of model.variants) {
      const item = items.find(
        (item) =>
          item.kind === kind &&
          item.digest === variant.digest &&
          variant.providers.some(
            (provider) => provider.sourceId === item.source.id,
          ),
      );
      const ref = item === undefined ? undefined : committableAssetRef(item);
      if (ref !== undefined) return ref;
    }
  }
  return undefined;
}

export function createModelInventory(options: ModelInventoryOptions) {
  const message = useAppMessage();
  type InventorySnapshot = {
    settings: ModelSettingsState;
    mounts: readonly MountDescriptor[];
    models: readonly LogicalModel[];
    observed: readonly AssetBrowserItem[];
    partialError: PageLoadError | undefined;
  };
  const page = createPageLoad<InventorySnapshot>();
  const [progressive, setProgressive] = createSignal<InventorySnapshot>();
  const active = () => page.value() ?? progressive();
  const settings = () => active()?.settings;
  const mounts = () => active()?.mounts ?? [];
  const models = () => active()?.models ?? [];
  const [jobs, setJobs] = createSignal<readonly ModelDownloadJob[]>([], {
    equals: (previous, next) =>
      JSON.stringify(previous) === JSON.stringify(next),
  });
  const observed = () => active()?.observed ?? [];
  const loading = () => active() === undefined && page.pending();
  const partialError = () => active()?.partialError;
  const loadFailed = () => page.error() as PageLoadError | undefined;
  let controller: AbortController | undefined;

  createEffect(() => {
    const inventory = options.downloadJobs?.();
    setJobs(inventory?.get() ?? []);
    if (inventory) onCleanup(inventory.subscribe(setJobs));
  });

  const read = async (
    connection: DinksterConnection,
    wantedKind: string | undefined,
    abort: AbortController,
  ) => {
    const hadKnown = untrack(() => page.value() !== undefined);
    const fallbackMessage = message(
      hadKnown ? "assets.models.refreshFailed" : "panel.modelsLoadFailed",
    );
    try {
      const [nextSettings, discovered] = await Promise.all([
        engineModelSettingsRead(connection)(),
        engineMountsListRead(connection)(),
      ]);
      abort.signal.throwIfAborted();
      const { items, models, failedSources, sourceCount } =
        await loadModelFiles(
          connection,
          nextSettings,
          discovered,
          wantedKind,
          abort.signal,
          (partial) => {
            if (abort.signal.aborted || page.value() !== undefined) return;
            setProgressive({
              settings: nextSettings,
              mounts: discovered,
              observed: partial.items,
              models: partial.models,
              partialError: undefined,
            });
          },
        );
      abort.signal.throwIfAborted();
      if (sourceCount > 0 && failedSources.size === sourceCount) {
        throw new PageLoadError(fallbackMessage, true);
      }
      const partialError =
        failedSources.size > 0
          ? new PageLoadError(
              message("assets.models.partialFailure", {
                folders: nextSettings.locations
                  .filter((location) =>
                    location.mounts.some((id) =>
                      failedSources.has(`mount:${id}`),
                    ),
                  )
                  .map((location) => location.id)
                  .join(", "),
              }),
              true,
            )
          : undefined;
      return {
        settings: nextSettings,
        mounts: discovered,
        observed: items,
        models,
        partialError,
      };
    } catch (cause) {
      throw pageLoadFailure(cause, fallbackMessage);
    }
  };
  const load = async (connection: DinksterConnection): Promise<void> => {
    controller?.abort();
    const abort = new AbortController();
    controller = abort;
    const wantedKind = options.kind?.();
    try {
      await page.load(
        retainedPageRead(
          connection,
          JSON.stringify([
            "model-inventory",
            connection.principalGeneration.get(),
            wantedKind ?? "",
          ]),
          () => read(connection, wantedKind, abort),
        ),
        { cacheable: (answer) => answer.partialError === undefined },
      );
    } finally {
      if (controller === abort) setProgressive(undefined);
    }
  };
  createEffect(() => {
    const connection = options.connection();
    useSignal(connection.principalGeneration)();
    options.kind?.();
    setProgressive(undefined);
    untrack(() => options.onReset?.());
    const mountsRead = engineMountsListRead(connection);
    onCleanup(
      watchStoreTargetKey(connection, mountsRead.retained, () => {
        void load(connection);
      }),
    );
    onCleanup(
      connection.onLibraryChanged((kinds) => {
        if (classifyLibraryChange(kinds) === "additions") void load(connection);
      }),
    );
    onCleanup(() => controller?.abort());
    untrack(() => {
      invalidateModelSettingsStore(connection, { notify: false });
      void load(connection);
    });
  });
  const completedJobs = createMemo(() =>
    JSON.stringify(
      jobs()
        .filter((job) => job.status === "completed")
        .map((job) => [job.jobId, job.indexingPending ?? false]),
    ),
  );
  createEffect(() => {
    const completed = completedJobs();
    const connection = options.connection();
    if (completed !== "[]")
      untrack(() => {
        invalidateMountsStore(connection, { notify: false });
        invalidateModelSettingsStore(connection, { notify: false });
        void load(connection);
      });
  });
  const locations = createMemo(() => {
    const configured = settings()?.locations ?? [];
    const destinations = new Map(
      jobs()
        .filter((job) => job.status !== "completed")
        .map((job) => [job.mount, job]),
    );
    return [
      ...configured.filter(
        (location) =>
          location.enabled ||
          location.mounts.some((mount) => destinations.has(mount)),
      ),
      ...[...destinations.values()]
        .filter(
          (job) =>
            !configured.some((location) => location.mounts.includes(job.mount)),
        )
        .map((job) => ({
          id: job.mount,
          mounts: [job.mount],
          path: job.destination.replace(/[\\/][^\\/]*$/, ""),
        })),
    ];
  });
  const reading = createMemo(() => {
    const readers = mounts().filter(
      (mount) =>
        mount.state === "scanning" &&
        locations().some(
          (location) =>
            (options.folder() === "" || location.id === options.folder()) &&
            location.mounts.includes(mount.id),
        ),
    );
    return readers.length === 0
      ? undefined
      : readers.reduce(
          (sum, mount) => ({
            filesDone: sum.filesDone + (mount.scanProgress?.filesDone ?? 0),
            filesTotal: sum.filesTotal + (mount.scanProgress?.filesTotal ?? 0),
            bytesDone: sum.bytesDone + (mount.scanProgress?.bytesDone ?? 0),
            bytesTotal: sum.bytesTotal + (mount.scanProgress?.bytesTotal ?? 0),
            waitingForRun:
              sum.waitingForRun && mount.scanProgress?.waitingForRun === true,
          }),
          {
            filesDone: 0,
            filesTotal: 0,
            bytesDone: 0,
            bytesTotal: 0,
            waitingForRun: true,
          },
        );
  });
  const mountById = createMemo(
    () => new Map(mounts().map((mount) => [mount.id, mount])),
  );
  const locationByMount = createMemo(() => {
    const index = new Map<string, ReturnType<typeof locations>[number]>();
    for (const location of locations()) {
      for (const mountId of location.mounts) {
        if (!index.has(mountId)) index.set(mountId, location);
      }
    }
    return index;
  });
  const providersFor = (variant: LogicalModelVariant) => {
    const selectedFolder = options.folder();
    const index = locationByMount();
    const seen = new Set<string>();
    const matched: ReturnType<typeof locations>[number][] = [];
    for (const provider of variant.providers) {
      if (!provider.sourceId.startsWith("mount:")) continue;
      const location = index.get(provider.sourceId.slice("mount:".length));
      if (
        !location ||
        (selectedFolder !== "" && location.id !== selectedFolder) ||
        seen.has(location.id)
      )
        continue;
      seen.add(location.id);
      matched.push(location);
    }
    return matched;
  };
  const observedByDigest = createMemo(() => {
    const indexed = new Map<string, AssetBrowserItem[]>();
    for (const item of observed()) {
      const key = JSON.stringify([item.kind, item.digest]);
      const entries = indexed.get(key);
      if (entries) entries.push(item);
      else indexed.set(key, [item]);
    }
    return indexed;
  });
  const localItem = (model: LogicalModel, variant: LogicalModelVariant) => {
    const providers = new Set(
      providersFor(variant).flatMap((location) =>
        location.mounts.map((mount) => `mount:${mount}`),
      ),
    );
    return observedByDigest()
      .get(JSON.stringify([model.kind, variant.digest]))
      ?.find((candidate) => providers.has(candidate.source.id));
  };
  const localRef = (model: LogicalModel, variant: LogicalModelVariant) => {
    const item = localItem(model, variant);
    return item ? committableAssetRef(item) : undefined;
  };
  const currentJobs = createMemo(() =>
    [
      ...new Map(
        jobs().map((job) => [
          JSON.stringify([job.kind, job.name, job.digest ?? null, job.mount]),
          job,
        ]),
      ).values(),
    ].filter((job) => job.status !== "completed"),
  );
  const inventory = createMemo<readonly LogicalModel[]>(() => {
    const result = models().map((model) => ({
      ...model,
      variants: [...model.variants],
    }));
    for (const job of currentJobs()) {
      if (!locationByMount().has(job.mount)) continue;
      let model = result.find(
        (candidate) =>
          candidate.kind === job.kind &&
          (candidate.displayName === job.name ||
            candidate.aliases.includes(job.name)),
      );
      if (!model) {
        model = {
          logicalId: `local-name:${job.name}`,
          displayName: job.name,
          kind: job.kind,
          aliases: [job.name],
          variants: [],
        };
        result.push(model);
      }
      const variantId = job.digest ?? `download:${job.name}`;
      const index = model.variants.findIndex(
        (variant) =>
          variant.variantId === variantId && variant.digest === job.digest,
      );
      const previous = model.variants[index];
      const provider = {
        sourceId: `mount:${job.mount}`,
        sourceKind: "resolver" as const,
        label: job.mount,
      };
      const variant: LogicalModelVariant = previous
        ? {
            ...previous,
            providers: [
              ...previous.providers.filter(
                (entry) => entry.sourceId !== provider.sourceId,
              ),
              provider,
            ],
          }
        : {
            variantId,
            logicalId: model.logicalId,
            size: job.size,
            ...(job.digest === undefined ? {} : { digest: job.digest }),
            providers: [provider],
            availability: "downloadable",
            compatibility: { status: "unknown" },
            conflicts: [],
          };
      if (index < 0) model.variants.push(variant);
      else model.variants[index] = variant;
    }
    return result;
  });
  const jobFor = (model: LogicalModel, variant: LogicalModelVariant) =>
    [...currentJobs()]
      .reverse()
      .find(
        (job) =>
          job.kind === model.kind &&
          job.digest === variant.digest &&
          (model.displayName === job.name ||
            model.aliases.includes(job.name)) &&
          providersFor(variant).some((location) =>
            location.mounts.includes(job.mount),
          ),
      );
  /** The models of one kind ('' for every kind) whose name or other names hold the query, by name. */
  const visible = (kind: string, query: string) =>
    inventory()
      .flatMap((model) => {
        if (kind !== "" && model.kind !== kind) return [];
        const search = query.trim().toLocaleLowerCase();
        if (
          search &&
          ![model.displayName, ...model.aliases].some((name) =>
            name.toLocaleLowerCase().includes(search),
          )
        )
          return [];
        const variants = model.variants.filter(
          (variant) => providersFor(variant).length > 0,
        );
        return variants.length ? [{ ...model, variants }] : [];
      })
      .sort((left, right) => left.displayName.localeCompare(right.displayName));
  const versionKey = (variant: LogicalModelVariant) =>
    JSON.stringify([variant.variantId, variant.digest ?? null]);
  const modelKey = (model: LogicalModel) =>
    JSON.stringify([model.kind, model.logicalId]);
  const versionFile = (model: LogicalModel, variant: LogicalModelVariant) =>
    localRef(model, variant)?.virtualPath.replace(
      /^(?:mounts|model-files)\/[^/]+\//,
      "",
    ) ||
    jobFor(model, variant)?.file ||
    logicalModelVariantName(variant);
  /** Every observed copy of a version, as its path inside the model location's folder, one each. */
  const filePaths = (model: LogicalModel, variant: LogicalModelVariant) => {
    const byMount = mountById();
    const byLocation = locationByMount();
    return [
      ...new Set(
        (
          observedByDigest().get(
            JSON.stringify([model.kind, variant.digest]),
          ) ?? []
        ).map((item) => {
          const mountId = item.source.id.startsWith("mount:")
            ? item.source.id.slice("mount:".length)
            : "";
          const mount = byMount.get(mountId);
          const location = byLocation.get(mountId);
          const root = location?.path.replaceAll("\\", "/").replace(/\/$/, "");
          const mounted = mount?.path?.replaceAll("\\", "/").replace(/\/$/, "");
          const folder =
            root && mounted?.startsWith(`${root}/`)
              ? mounted.slice(root.length + 1)
              : "";
          const relative =
            item.virtualPath?.replace(/^mounts\/[^/]+\//, "") ?? item.name;
          return folder ? `${folder}/${relative}` : relative;
        }),
      ),
    ];
  };
  /**
   * One list row per model. `age` names a version's file time when the row
   * shows it. The details are the file, each path with its full text in a
   * tooltip, and the model folder.
   */
  const rows = (
    models: readonly LogicalModel[],
    kindLabel: (kind: string) => string,
    options: { readonly age?: (modifiedAt: number) => string } = {},
  ): readonly ProductModel[] =>
    models.map((model) => ({
      id: modelKey(model),
      name: model.displayName,
      kind: kindLabel(model.kind),
      versions: model.variants.map((variant) => {
        const job = jobFor(model, variant);
        const item = localItem(model, variant);
        const installed =
          item !== undefined && committableAssetRef(item) !== undefined;
        const file = versionFile(model, variant);
        const name = modelVersionName(
          model,
          variant,
          (candidate) =>
            providersFor(candidate)
              .map((location) => location.id)
              .join(", "),
          (candidate) => versionFile(model, candidate),
        );
        const aliases = modelOtherNames(
          model.aliases,
          variant,
          model.displayName,
          file,
        );
        const fileLabel = message("assets.models.fileLabel");
        return {
          id: versionKey(variant),
          name,
          ...(variant.size !== undefined
            ? { size: formatByteSize(variant.size) }
            : {}),
          ...(variant.precision ? { precision: variant.precision } : {}),
          ...(options.age && installed && item?.modifiedAt !== undefined
            ? { age: options.age(item.modifiedAt) }
            : {}),
          state: installed
            ? "installed"
            : job?.status === "failed" || job?.status === "cancelled"
              ? "not-downloaded"
              : job?.status === "downloading"
                ? "downloading"
                : "checking",
          ...(!installed && job?.status === "downloading" && job.size > 0
            ? { progress: job.received / job.size }
            : {}),
          ...(!installed && job?.status === "downloading"
            ? {
                message:
                  job.size > 0
                    ? message("library.models.downloadProgress", {
                        percent: Math.round((job.received / job.size) * 100),
                        ...formatByteProgress(job.received, job.size),
                      })
                    : formatByteSize(job.received),
              }
            : {}),
          facts: [
            ...(installed
              ? [
                  {
                    label: fileLabel,
                    get value() {
                      return (
                        <For each={filePaths(model, variant)}>
                          {(path) => (
                            <span
                              class="asset-model-file"
                              dir="ltr"
                              data-tooltip-label={path}
                              data-tooltip-visible-label
                            >
                              {path}
                            </span>
                          )}
                        </For>
                      );
                    },
                  },
                ]
              : [
                  {
                    label: fileLabel,
                    value: message("assets.logicalModel.notDownloaded"),
                  },
                ]),
            {
              label: message("assets.models.folderLabel"),
              value: providersFor(variant)
                .map((location) => location.id)
                .join(", "),
            },
            ...(aliases.length
              ? [
                  {
                    label: message("library.models.aliases"),
                    get value() {
                      return (
                        <For each={aliases}>
                          {(alias) => <FolderPath value={alias} />}
                        </For>
                      );
                    },
                  },
                ]
              : []),
          ],
        };
      }),
    }));
  /** The newest file time of a model's versions on this machine; 0 when none has one. */
  const newestAt = (model: LogicalModel) =>
    Math.max(
      0,
      ...model.variants.map(
        (variant) => localItem(model, variant)?.modifiedAt ?? 0,
      ),
    );
  /** The first of a model's version files, by path inside its model folder. */
  const firstFile = (model: LogicalModel) =>
    model.variants.map((variant) => versionFile(model, variant)).sort()[0] ??
    "";
  /** The model a row's id names. */
  const model = (models: readonly LogicalModel[], modelId: string) =>
    models.find((candidate) => modelKey(candidate) === modelId);
  const resolve = (
    models: readonly LogicalModel[],
    modelId: string,
    versionId: string,
  ) => {
    const found = model(models, modelId);
    const variant = found?.variants.find(
      (candidate) => versionKey(candidate) === versionId,
    );
    return found && variant ? { model: found, variant } : undefined;
  };
  return {
    page,
    settings,
    mounts,
    locations,
    inventory,
    loading,
    partialError,
    loadFailed,
    reading,
    load: () => {
      const connection = options.connection();
      invalidateMountsStore(connection, { notify: false });
      invalidateModelSettingsStore(connection, { notify: false });
      return load(connection);
    },
    providersFor,
    localRef,
    jobFor,
    visible,
    rows,
    model,
    resolve,
    newestAt,
    firstFile,
    filePaths,
    versionId: versionKey,
  };
}

export type ModelInventory = ReturnType<typeof createModelInventory>;
