import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import {
  classifyLibraryChange,
  type DinksterConnection,
  type ModelDownloadJob,
  type MountSettings,
} from "@dinkster/client";
import {
  formatNumber,
  type CollectionEntry,
  type CollectionSource,
  type MessageParams,
  type ReadonlySignal,
} from "@dinkster/core";
import {
  createPageLoad,
  sharedPageRead,
  subscribeStoreKey,
  type PageLoadError,
  ProductButton as ProductFilledButton,
  ProductLoading,
  ProductNotice,
  ProductPanelMessage,
  ProductProgress,
} from "@dinkster/ui";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import Info from "lucide-solid/icons/info";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import type { LucideIcon } from "lucide-solid";
import {
  CollectionPanel,
  type CollectionPanelState,
} from "./CollectionPanel.js";
import type { CollectionViewMode } from "./collections.js";
import { assetCollectionSource } from "./asset-browser/collection-adapter.js";
import { mountAssetSource } from "./asset-browser/mountAssetSource.js";
import {
  ASSET_FAMILY_ICONS,
  AssetCard,
  AssetRow,
} from "./asset-browser/asset-tiles.js";
import {
  AssetFolderRows,
  AssetOptionsMenu,
  AssetPlaceMenu,
  AssetViewSwitch,
  assetPlaceLabel,
  assetSort,
  setAssetSort,
} from "./asset-browser/control-bar.js";
import { AssetEntrySelection } from "./asset-browser/rail.js";
import { AssetModels } from "./asset-browser/asset-models.js";
import { Icon } from "./Icon.js";
import { ProductButton } from "./ProductControls.js";
import { useAppMessage } from "./locale.js";
import { ProductEmptyState } from "./ProductSurfaces.js";
import { pageLoadFailure } from "./request-failure.js";
import { activeProjectId } from "./projects.js";
import { useSignal } from "./solid-adapter.js";
import { invalidateMountsStore } from "./data-invalidation.js";
import { engineMountSettingsRead } from "./engine-reads.js";
import {
  draggableMediaAsset,
  endAssetDrag,
  startAssetDrag,
  type AssetDrag,
} from "./asset-browser/drag.js";
import { ProductRetryButton } from "@dinkster/ui";
import Search from "lucide-solid/icons/search";

type AssetMessage = (key: string, params?: MessageParams) => string;

interface AssetKindChoice {
  readonly id: string;
  readonly icon: LucideIcon;
  /** The kind sent with every page; absent for All, and for Models, which lists the model folders instead. */
  readonly kind?: string;
  /** The view until the person changes it for this kind. */
  readonly view: CollectionViewMode;
}

/** The row of kinds. Masks are images. Latent joins only once the engine holds one. */
const KINDS: readonly AssetKindChoice[] = [
  { id: "all", icon: LayoutGrid, view: "grid" },
  {
    id: "images",
    icon: ASSET_FAMILY_ICONS.image,
    kind: "media/image",
    view: "grid",
  },
  {
    id: "video",
    icon: ASSET_FAMILY_ICONS.video,
    kind: "media/video",
    view: "grid",
  },
  {
    id: "audio",
    icon: ASSET_FAMILY_ICONS.audio,
    kind: "media/audio",
    view: "list",
  },
  {
    id: "3d",
    icon: ASSET_FAMILY_ICONS.model3d,
    kind: "media/model3d",
    view: "grid",
  },
  {
    id: "text",
    icon: ASSET_FAMILY_ICONS.text,
    kind: "document/text",
    view: "list",
  },
  { id: "models", icon: ASSET_FAMILY_ICONS.model, view: "list" },
  {
    id: "latent",
    icon: ASSET_FAMILY_ICONS.latent,
    kind: "data/latent",
    view: "list",
  },
];

const VIEW_KEY = "dinkster.assetsPanel.view.v1";

function assetState(
  state: CollectionPanelState,
  message: AssetMessage,
  widen?: () => void,
  widerLabel?: string,
) {
  if (state.kind === "loading")
    return <ProductLoading label={message("assets.state.loading.title")} />;
  if (state.kind === "error")
    return (
      <ProductNotice tone="error">
        {message("assets.state.error.title")}
        {state.message ? `: ${state.message}` : ""}
      </ProductNotice>
    );
  if (state.kind === "no-match") {
    const action =
      widen && widerLabel ? (
        <ProductFilledButton density="panel" icon={Search} onClick={widen}>
          {widerLabel}
        </ProductFilledButton>
      ) : undefined;
    return (
      <ProductEmptyState
        title={message("assets.state.noMatch.title")}
        action={action}
      />
    );
  }
  return <ProductEmptyState title={message("assets.state.empty.title")} />;
}

export function AssetsBody(props: {
  readonly connection: DinksterConnection;
  readonly backendId: string;
  readonly baseUrl?: string;
  readonly backendLabel?: string;
  readonly onOpenStorage?: () => void;
  readonly mountFocus?: { readonly mountId: string } | undefined;
  /** Opens the kind Models at one model folder. */
  readonly modelsFocus?: { readonly modelLocationId: string } | undefined;
  readonly onAddModelFolder?: () => void;
  readonly modelDownloads?: ReadonlySignal<readonly ModelDownloadJob[]>;
  readonly onModelDownload?: (job: ModelDownloadJob) => void;
  readonly initialKindId?: string | undefined;
  readonly onKindChange?: (id: string) => void;
}) {
  const message = useAppMessage();
  const project = activeProjectId();
  const discovery = createPageLoad<MountSettings>();
  const mounts = createMemo(
    () =>
      discovery
        .value()
        ?.mounts.filter(
          (mount) =>
            !mount.kind?.startsWith("model/") &&
            (mount.state === "ready" || mount.state === "scanning"),
        ) ?? [],
  );
  const loading = () => discovery.value() === undefined && discovery.pending();
  const discoveryError = () => discovery.error() as PageLoadError | undefined;
  const [retryTick, setRetryTick] = createSignal(0);
  const [refreshTick, setRefreshTick] = createSignal(0);
  const outputUnconfigured = () =>
    discovery.value() !== undefined &&
    discovery.value()?.outputMount === undefined;
  const [recursive, setRecursive] = createSignal(true);
  const [kindId, setKindId] = createSignal(props.initialKindId ?? "all");
  createEffect(() => props.onKindChange?.(kindId()));
  const [widenSearch, setWidenSearch] = createSignal<() => void>();
  const [widerLabel, setWiderLabel] = createSignal<string>();
  let finishDiscovery!: () => void;
  let discoveryGate = new Promise<void>((resolve) => {
    finishDiscovery = resolve;
  });
  const resetDiscoveryGate = () => {
    discoveryGate = new Promise<void>((resolve) => {
      finishDiscovery = resolve;
    });
  };

  createEffect(() => {
    retryTick();
    const connection = props.connection;
    const principal = useSignal(connection.principalGeneration)();
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    let scanning = false;
    resetDiscoveryGate();
    const discover = async (): Promise<void> => {
      const request = ++generation;
      if (timer !== undefined) clearTimeout(timer);
      try {
        const hadMounts = untrack(() => discovery.value()) !== undefined;
        const baseSettings = engineMountSettingsRead(connection);
        await discovery.load(
          sharedPageRead(
            connection,
            JSON.stringify(["asset-mounts", principal]),
            async () => {
              try {
                return await baseSettings();
              } catch (reason) {
                throw pageLoadFailure(
                  reason,
                  message(
                    hadMounts
                      ? "assets.folders.refreshFailed"
                      : "panel.assetsLoadFailed",
                  ),
                  message("request.access.assets"),
                );
              }
            },
            (answer) => {
              scanning = answer.mounts.some(
                (mount) =>
                  !mount.kind?.startsWith("model/") &&
                  (mount.state === "pending" || mount.state === "scanning"),
              );
              return !scanning;
            },
          ),
        );
        if (!active || request !== generation) return;
        if (scanning) {
          timer = setTimeout(() => {
            invalidateMountsStore(connection);
            void discover();
          }, 1000);
        }
      } finally {
        if (
          active &&
          request === generation &&
          !discovery.pending() &&
          discovery.value() !== undefined
        )
          finishDiscovery();
      }
    };
    const unsubscribe = connection.onEvent((event) => {
      if (event.kind === "nodeOutput" || event.kind === "completed")
        setRefreshTick((tick) => tick + 1);
    });
    const watchedMounts = engineMountSettingsRead(connection);
    const unsubscribeMounts = subscribeStoreKey(
      watchedMounts.retained.owner,
      watchedMounts.retained.key,
      () => {
        void discover();
      },
    );
    const unsubscribeLibrary = connection.onLibraryChanged((kinds) => {
      if (classifyLibraryChange(kinds) !== "authority")
        setRefreshTick((tick) => tick + 1);
    });
    void discover();
    onCleanup(() => {
      active = false;
      finishDiscovery();
      unsubscribe();
      unsubscribeMounts();
      unsubscribeLibrary();
      if (timer !== undefined) clearTimeout(timer);
    });
  });

  const kinds = createMemo(() =>
    KINDS.filter(
      (choice) =>
        choice.id !== "latent" ||
        mounts().some((mount) => mount.kinds?.includes("data/latent") === true),
    ),
  );
  const kind = () =>
    kinds().find((choice) => choice.id === kindId()) ?? KINDS[0]!;
  const searchLabel = () =>
    kindId() === "all"
      ? message("assets.search")
      : message("assets.search.kind", {
          kind: message(`assets.kind.${kindId()}`).toLocaleLowerCase(),
        });
  createEffect(() => {
    if (!kinds().some((choice) => choice.id === kindId())) setKindId("all");
  });
  createEffect(() => {
    if (props.modelsFocus !== undefined) setKindId("models");
  });
  const placeLabel = (id: string) =>
    assetPlaceLabel(
      id,
      message,
      mounts().find((mount) => mount.id === id)?.name,
    );
  const assetUrl = (digest: string) => props.connection.assetUrl(digest);

  const adapters = createMemo(() => {
    const names = Object.fromEntries(
      mounts().map((mount) => [mount.id, placeLabel(mount.id)]),
    );
    return [
      ...(mounts().length === 1
        ? []
        : [
            mountAssetSource(
              props.connection,
              mounts().map((mount) => mount.id),
              { folders: true, names },
            ),
          ]),
      ...mounts().map((mount) =>
        mountAssetSource(props.connection, mount.id, { folders: true, names }),
      ),
    ];
  });
  const KindRow = () => (
    <div
      class="asset-kinds"
      role="radiogroup"
      aria-label={message("assets.kind.label")}
    >
      <For each={kinds()}>
        {(choice) => (
          <ProductButton
            class="asset-kind"
            variant="ghost"
            size="compact"
            role="radio"
            aria-checked={choice.id === kindId()}
            aria-label={message(`assets.kind.${choice.id}`)}
            data-tooltip-label={message(`assets.kind.${choice.id}`)}
            data-testid="asset-kind"
            data-kind={choice.id}
            icon={choice.icon}
            onClick={() => setKindId(choice.id)}
          />
        )}
      </For>
    </div>
  );

  const sources = createMemo((): readonly CollectionSource[] => {
    const owner = props.baseUrl ?? "";
    return adapters().map((adapter) => {
      const source = assetCollectionSource(adapter, { assetUrl });
      return {
        ...source,
        get ready() {
          return discoveryGate;
        },
        page: async (request) => {
          if (discoveryError() && mounts().length === 0)
            return { items: [], owner };
          return { ...(await source.page(request)), owner };
        },
        label:
          adapter.id === "all-mounts"
            ? message("assets.place.all")
            : placeLabel(adapter.label),
        filters: [],
      };
    });
  });

  const DiscoveryStatus = () => (
    <>
      <Show when={discoveryError()} keyed>
        {(failure) => (
          <ProductPanelMessage
            testId="assets-error"
            tone="error"
            message={failure.message}
            action={
              failure.retryable ? (
                <ProductRetryButton
                  pending={discovery.pending()}
                  data-testid="assets-retry"
                  onClick={() => {
                    setRetryTick((tick) => tick + 1);
                  }}
                />
              ) : undefined
            }
          />
        )}
      </Show>
      <For each={mounts().filter((mount) => mount.state === "scanning")}>
        {(mount) => {
          const label = `${placeLabel(mount.id)}: ${
            mount.scanProgress
              ? message("projectFolders.scanning", {
                  done: mount.scanProgress.filesDone,
                  total: mount.scanProgress.filesTotal,
                })
              : message("assets.readingFolder")
          }`;
          return (
            <div
              class="asset-scan-progress"
              data-testid="assets-reading-folder"
              role="status"
            >
              <span>{label}</span>
              <ProductProgress
                label={label}
                value={
                  mount.scanProgress && mount.scanProgress.filesTotal > 0
                    ? mount.scanProgress.filesDone /
                      mount.scanProgress.filesTotal
                    : undefined
                }
              />
            </div>
          );
        }}
      </For>
    </>
  );

  return (
    <div
      class="assets-panel"
      data-testid="assets-overlay"
      onDragEnd={endAssetDrag}
    >
      <Show
        when={kindId() !== "models"}
        fallback={
          <AssetModels
            connection={props.connection}
            kinds={<KindRow />}
            onOpenStorage={props.onOpenStorage}
            onAddModelFolder={props.onAddModelFolder}
            downloadJobs={props.modelDownloads}
            onDownload={props.onModelDownload}
            focus={props.modelsFocus}
          />
        }
      >
        <CollectionPanel
          sources={sources()}
          pageSize={60}
          pagination="scroll"
          virtualize
          recursive={recursive()}
          sort={assetSort()}
          hostFolders
          hideCount
          keepControlsOnError
          afterItems={DiscoveryStatus}
          hostFilters={kind().kind === undefined ? {} : { kind: kind().kind! }}
          drag={{
            enabled: (entry, owner) =>
              owner === (props.baseUrl ?? "") &&
              activeProjectId() === project &&
              draggableMediaAsset(entry) !== undefined,
            start: (entry, event, owner) => {
              const asset = draggableMediaAsset(entry);
              if (
                !asset ||
                !event.dataTransfer ||
                owner !== (props.baseUrl ?? "") ||
                activeProjectId() !== project
              ) {
                event.preventDefault();
                return;
              }
              const data: AssetDrag = { project, baseUrl: owner, asset };
              startAssetDrag(event.dataTransfer, data);
            },
          }}
          refreshTick={refreshTick}
          modeKey={`${VIEW_KEY}:${kind().id}`}
          defaultMode={kind().view}
          searchPriority="primary"
          searchLabel={searchLabel()}
          searchPlaceholder={searchLabel()}
          errorMessage={message("panel.assetsLoadFailed")}
          toolbarActions={(sourceId) => (
            <AssetOptionsMenu
              sort={assetSort()}
              onSort={setAssetSort}
              subfolders={sourceId === "all-mounts" ? undefined : recursive()}
              onSubfolders={setRecursive}
            />
          )}
          navigation={({
            selectedId,
            select,
            folder,
            folders,
            navigate,
            mode,
            setMode,
          }) => {
            let appliedFocus: { readonly mountId: string } | undefined;
            createEffect(() => {
              const request = props.mountFocus;
              if (
                !request ||
                request === appliedFocus ||
                !sources().some(
                  (source) => source.id === `mount:${request.mountId}`,
                )
              )
                return;
              appliedFocus = request;
              untrack(() => select(`mount:${request.mountId}`));
            });
            createEffect(() => {
              setWidenSearch(() =>
                selectedId() === "all-mounts" ||
                (recursive() && mounts().length === 1)
                  ? undefined
                  : !recursive()
                    ? () => setRecursive(true)
                    : () => {
                        setRecursive(true);
                        select("all-mounts");
                      },
              );
              setWiderLabel(
                selectedId() === "all-mounts"
                  ? undefined
                  : message(
                      !recursive()
                        ? "assets.search.subfolders"
                        : "assets.search.allMounts",
                    ),
              );
            });
            const openFolder = (entry: CollectionEntry) => {
              const path = entry.folder?.path ?? "";
              if (selectedId() !== "all-mounts") {
                navigate(path);
                return;
              }
              const slash = path.indexOf("/");
              select(
                `mount:${slash < 0 ? path : path.slice(0, slash)}`,
                slash < 0 ? "" : path.slice(slash + 1),
              );
            };
            // A chosen kind hides the folders that hold none of it.
            const shownFolders = () =>
              kind().kind === undefined
                ? folders()
                : folders().filter((entry) => entry.folder?.count !== 0);
            return (
              <>
                <KindRow />
                <div class="asset-control-row">
                  <AssetPlaceMenu
                    places={sources().map((source) => ({
                      id: source.id,
                      label:
                        source.id === "all-mounts" && kindId() !== "all"
                          ? message("assets.place.allKind", {
                              kind: message(
                                `assets.kind.${kindId()}`,
                              ).toLocaleLowerCase(),
                            })
                          : source.label,
                    }))}
                    allId="all-mounts"
                    selectedId={selectedId()}
                    folder={folder()}
                    onFolder={navigate}
                    onStorage={props.onOpenStorage}
                    onSelect={(id) => {
                      if (id === selectedId()) navigate("");
                      else {
                        setRecursive(true);
                        select(id);
                      }
                    }}
                  />
                  <AssetViewSwitch mode={mode()} onMode={setMode} />
                </div>
                <Show when={outputUnconfigured()}>
                  <div
                    class="asset-notice"
                    data-testid="assets-output-unconfigured"
                    role="status"
                  >
                    <Icon icon={Info} />
                    <span class="asset-notice-text">
                      {message("assets.notice.noOutput")}
                    </span>
                    <Show when={props.onOpenStorage}>
                      <ProductFilledButton
                        density="panel"
                        icon={FolderOpen}
                        onClick={() => props.onOpenStorage?.()}
                      >
                        {message("storagePanel.title")}
                      </ProductFilledButton>
                    </Show>
                  </div>
                </Show>
                <AssetFolderRows
                  rows={shownFolders().map((entry) => ({
                    id: entry.id,
                    label: entry.title,
                    count:
                      entry.folder?.count === undefined
                        ? undefined
                        : formatNumber(entry.folder.count),
                    tooltip: entry.folder?.path,
                  }))}
                  icon={Folder}
                  label={message("assets.folders.label")}
                  scope={JSON.stringify([selectedId(), folder()])}
                  onOpen={(id) => {
                    const entry = shownFolders().find(
                      (candidate) => candidate.id === id,
                    );
                    if (entry) openFolder(entry);
                  }}
                />
              </>
            );
          }}
          renderState={(state) =>
            (loading() && state.kind !== "loading") ||
            (discoveryError() && mounts().length === 0) ? (
              <></>
            ) : (
              assetState(state, message, widenSearch(), widerLabel())
            )
          }
          entryContent={(entry, selected, scope) => (
            <Show
              when={scope.mode() === "grid"}
              fallback={<AssetRow entry={entry()} assetUrl={assetUrl} />}
            >
              <AssetCard
                entry={entry()}
                assetUrl={assetUrl}
                picked={selected() ? true : undefined}
              />
            </Show>
          )}
          detailPlacement="inline"
          detailRail={(entry) => (
            <Show when={entry}>
              {(selected) => (
                <AssetEntrySelection
                  entry={selected()}
                  adapters={adapters()}
                  backendId={props.backendId}
                  connection={props.connection}
                  backendUrl={props.baseUrl ?? ""}
                  backendLabel={props.backendLabel}
                />
              )}
            </Show>
          )}
        />
      </Show>
    </div>
  );
}
