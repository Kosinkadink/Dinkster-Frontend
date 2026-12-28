import type { ComponentProps } from "solid-js";
import FolderOpen from "lucide-solid/icons/folder-open";
import type { PanelDescriptor, SurfaceContext } from "./panels.js";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import {
  RequestFailure,
  type DinksterConnection,
  type FolderRemovalPreview,
  type ModelLocationChildren,
  type ModelSettingsState,
  type MountDescriptor,
  type MountLocations,
  type MountSettings,
  type MountScanProgress,
} from "@dinkster/client";
import { canvasTypePaintForTheme, modelKindColorMap } from "@dinkster/canvas";
import {
  formatByteProgress,
  formatByteSize,
  semanticTokensForTheme,
} from "@dinkster/core";
import Ellipsis from "lucide-solid/icons/ellipsis";
import GripVertical from "lucide-solid/icons/grip-vertical";
import ListOrdered from "lucide-solid/icons/list-ordered";
import Download from "lucide-solid/icons/download";
import Check from "lucide-solid/icons/check";
import Plus from "lucide-solid/icons/plus";
import Upload from "lucide-solid/icons/upload";
import Lock from "lucide-solid/icons/lock";
import Trash2 from "lucide-solid/icons/trash-2";
import {
  createPageLoad,
  ProductButton,
  ProductConfirmation,
  ProductCountStrip,
  ProductDisclosure,
  ProductField,
  ProductFieldError,
  ProductIcon,
  ProductIconButton,
  ProductInlineProblem,
  ProductList,
  ProductListRow,
  ProductLoading,
  ProductMenu,
  ProductNotice,
  ProductPanelMessage,
  ProductPanelNavigation,
  ProductProgress,
  ProductSelect,
  ProductToast,
  type ProductMenuItem,
} from "@dinkster/ui";
import type { AppState, Backend } from "./app-state.js";
import { PanelPage } from "./PanelPage.js";
import { useSignal } from "./solid-adapter.js";
import { useAppMessage, useModelKindLabel } from "./locale.js";
import {
  EngineRestartConfirmation,
  engineHasRunningOrQueuedWork,
} from "./EngineRestartConfirmation.js";
import { ModelSettings } from "./ModelSettings.js";
import { MountFolderForm } from "./MountFolderForm.js";
import {
  failureMessage,
  folderFailureMessage,
  folderWriteFailureMessage,
} from "./request-failure.js";
import { FolderPath } from "./FolderPath.js";
import { normalizedPath, placeLabel } from "./storage-places.js";
import {
  dataRead,
  dataChanged,
  watchData,
  retainStoreInvalidation,
} from "./data-invalidation.js";
import {
  engineModelSettingsRead,
  engineMountLocationsRead,
  engineMountSettingsRead,
} from "./engine-reads.js";
import { DeleteFolderDialog } from "./DeleteFolderDialog.js";
import Ban from "lucide-solid/icons/ban";
import Boxes from "lucide-solid/icons/boxes";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import RotateCw from "lucide-solid/icons/rotate-cw";
import { ProductRetryButton } from "@dinkster/ui";

type NativeBackend = Extract<Backend, { protocol: "dinkster" }>;
type MenuEntry = ProductMenuItem | "separator";
type ModelLocation = ModelSettingsState["locations"][number];
const mountData = ["mounts", "mount-locations"] as const;
const folderData = [...mountData, "model-settings"] as const;
const folderWrites = [...folderData, "folder-removals"] as const;
type Place = {
  readonly location?: ModelLocation;
  readonly mount?: MountDescriptor;
};

/** The name of each page Storage shows in place of its place list. */
const pageTitles = {
  order: "storagePanel.order",
  folders: "storagePanel.addMount",
  "add-model": "storagePanel.addModelFolder",
  model: "modelSettings.edit",
  models: "modelSettings.title",
} as const;

/** Each place's square and its part of the size bar, biggest place first. */
const placePalette = [
  "CONTROL_NET",
  "IMAGE",
  "CONDITIONING",
  "MODEL",
  "LATENT",
  "MASK",
  "CLIP",
  "VAE",
] as const;

export function StoragePanel(props: {
  readonly app: AppState;
  readonly visible?: boolean;
  readonly focusBackend:
    | {
        readonly id: string;
        readonly hiddenModels?: boolean;
        readonly modelLocationId?: string;
        readonly addModelFolder?: boolean;
      }
    | undefined;
  readonly activeBackend: () => Backend;
  readonly onOpenAssets: (backend: Backend, mountId?: string) => void;
  readonly onOpenModels?: (backend: Backend, modelLocationId: string) => void;
}) {
  const message = useAppMessage();
  const backends = useSignal(props.app.backends);
  const [selected, setSelected] = createSignal<string>();
  createEffect(() => setSelected(props.focusBackend?.id));
  const backend = createMemo(
    () =>
      backends().find((row) => row.id === selected()) ?? props.activeBackend(),
  );
  return (
    <section class="dinkster-panel dinkster-stack" data-testid="storage-panel">
      <Show when={backends().length > 1}>
        <ProductSelect
          aria-label={message("storagePanel.backend")}
          value={backend().id}
          options={backends().map((row) => ({
            label: row.label,
            value: row.id,
          }))}
          onChange={setSelected}
        />
      </Show>
      <Show
        when={
          backend().protocol === "dinkster"
            ? (backend() as NativeBackend)
            : undefined
        }
        keyed
        fallback={
          <ProductPanelMessage message={message("storagePanel.noFolders")} />
        }
      >
        {(native) => {
          const status = useSignal(native.connection.status);
          const supervisor = useSignal(native.supervisor);
          return (
            <StorageFolders
              connection={native.connection}
              backendUrl={native.baseUrl}
              theme="dark"
              visible={props.visible !== false}
              onRestart={
                supervisor() && supervisor()?.state !== "starting"
                  ? () => props.app.restartEngine(native)
                  : undefined
              }
              connected={status() === "connected"}
              restartFailed={supervisor()?.state === "failed"}
              onFailure={(detail) =>
                props.app.recordHostLog("error", "Storage", detail)
              }
              focus={
                props.focusBackend?.id === native.id
                  ? props.focusBackend
                  : undefined
              }
              onOpenAssets={(id) => props.onOpenAssets(native, id)}
              onOpenModels={
                props.onOpenModels
                  ? (id) => props.onOpenModels?.(native, id)
                  : undefined
              }
            />
          );
        }}
      </Show>
    </section>
  );
}

export function StorageFolders(props: {
  readonly connection: DinksterConnection;
  readonly backendUrl: string;
  readonly visible?: boolean;
  readonly theme?: "dark" | "light";
  readonly onOpenAssets: (mountId?: string) => void;
  readonly onRestart?: (() => Promise<boolean>) | undefined;
  readonly restartFailed?: boolean | undefined;
  readonly connected?: boolean | undefined;
  readonly onFailure?: ((detail: string) => void) | undefined;
  readonly focus?:
    | {
        readonly hiddenModels?: boolean;
        readonly modelLocationId?: string;
        readonly addModelFolder?: boolean;
      }
    | undefined;
  readonly onOpenModels?: ((modelLocationId: string) => void) | undefined;
}) {
  const message = useAppMessage();
  const settingsPage = createPageLoad<MountSettings | undefined>();
  const locationsPage = createPageLoad<MountLocations | undefined>();
  const modelsPage = createPageLoad<ModelSettingsState | undefined>();
  const removalsPage = createPageLoad<
    Awaited<ReturnType<DinksterConnection["folderRemovals"]>> | undefined
  >();
  const [retryView, setRetryView] = createSignal<{
    readonly settings: MountSettings | undefined;
    readonly locations: MountLocations | undefined;
    readonly models: ModelSettingsState | undefined;
  }>();
  const settings = () => retryView()?.settings ?? settingsPage.value();
  const locations = () =>
    isAccessRefusal(locationsPage.error())
      ? undefined
      : (retryView()?.locations ?? locationsPage.value());
  const models = () =>
    isAccessRefusal(modelsPage.error())
      ? undefined
      : (retryView()?.models ?? modelsPage.value());
  const isAccessRefusal = (failure: Error | undefined) =>
    failure instanceof RequestFailure &&
    (failure.status === 401 || failure.status === 403);
  const operatorNotice = () =>
    isAccessRefusal(locationsPage.error()) ||
    isAccessRefusal(modelsPage.error());
  const kindLabel = useModelKindLabel();
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [restartPending, setRestartPending] = createSignal(false);
  const [restartError, setRestartError] = createSignal(false);
  const [confirmRestart, setConfirmRestart] = createSignal(false);
  const [editing, setEditing] = createSignal<
    "model" | "models" | "add-model" | "folders" | "order"
  >();
  const [editModel, setEditModel] = createSignal<string>();
  // A folder page opened from Model management returns there.
  const [fromModels, setFromModels] = createSignal(false);
  const [leaving, setLeaving] = createSignal<{
    readonly id: string;
    readonly model: boolean;
    readonly saving?: boolean;
    readonly location?: string;
  }>();
  const [replacement, setReplacement] = createSignal("");
  const [notification, setNotification] = createSignal<{
    readonly message: string;
    readonly tone?: "error" | "success";
  }>();
  const [deleting, setDeleting] = createSignal<{
    readonly folder: FolderRemovalPreview;
    readonly name: string;
    readonly trackingOnly: boolean;
    readonly location?: string;
  }>();
  const [openedModels, setOpenedModels] = createSignal<readonly string[]>([]);
  const [openedOtherChildren, setOpenedOtherChildren] = createSignal<
    readonly string[]
  >([]);
  let generation = 0;
  let settingsSeq = 0;
  let locationsSeq = 0;
  let modelsSeq = 0;
  let removalsSeq = 0;
  let loggedMounts = new Map<string, MountDescriptor>();
  let loggedModelErrors = new Map<string, string>();
  let drawnUsedKeys: string[] = [];
  let pinTimer: ReturnType<typeof setTimeout> | undefined;
  const clearDrawnOrder = () => {
    if (pinTimer !== undefined) {
      clearTimeout(pinTimer);
      pinTimer = undefined;
    }
    drawnUsedKeys = [];
  };
  const cancelReads = () => {
    settingsSeq++;
    locationsSeq++;
    modelsSeq++;
    removalsSeq++;
  };
  const readSettings = async () => {
    const request = ++settingsSeq;
    const owner = generation;
    const current = () => owner === generation && request === settingsSeq;
    try {
      const next = await engineMountSettingsRead(props.connection)();
      if (!current()) return settingsPage.value();
      for (const mount of next.mounts) {
        const previous = loggedMounts.get(mount.id);
        if (
          mount.state === "failed" &&
          mount.error &&
          (previous?.state !== "failed" || previous.error !== mount.error)
        )
          props.onFailure?.(mount.error);
        if (mount.saveError && previous?.saveError !== mount.saveError)
          props.onFailure?.(mount.saveError);
      }
      loggedMounts = new Map(next.mounts.map((mount) => [mount.id, mount]));
      return next;
    } catch {
      if (!current() || restartPending()) return settingsPage.value();
      throw new Error(message("panel.storageLoadFailed"));
    }
  };
  const readLocations = async () => {
    const request = ++locationsSeq;
    const owner = generation;
    const current = () => owner === generation && request === locationsSeq;
    const next = await engineMountLocationsRead(props.connection)();
    return current() ? next : locationsPage.value();
  };
  const readModels = async () => {
    const request = ++modelsSeq;
    const owner = generation;
    const current = () => owner === generation && request === modelsSeq;
    const next = await engineModelSettingsRead(props.connection)();
    if (!current()) return modelsPage.value();
    const errors = new Map<string, string>();
    for (const { id, readError } of next.locations) {
      if (!readError) continue;
      if (loggedModelErrors.get(id) !== readError) props.onFailure?.(readError);
      errors.set(id, readError);
    }
    loggedModelErrors = errors;
    return next;
  };
  const readRemovals = async () => {
    const request = ++removalsSeq;
    const owner = generation;
    const current = () => owner === generation && request === removalsSeq;
    const next = await Promise.resolve().then(() =>
      props.connection.folderRemovals(),
    );
    return current() ? next : removalsPage.value();
  };
  const principal = createMemo(() =>
    useSignal(props.connection.principalGeneration),
  );
  const settingsRead = createMemo(() =>
    dataRead(
      props.connection,
      "mounts",
      ["storage-settings", principal()()],
      () => readSettings(),
      { live: false, cacheable: (answer) => answer !== undefined },
    ),
  );
  const locationsRead = createMemo(() =>
    dataRead(
      props.connection,
      "mount-locations",
      ["storage-locations", principal()()],
      () => readLocations(),
      { live: false, cacheable: (answer) => answer !== undefined },
    ),
  );
  const modelsRead = createMemo(() =>
    dataRead(
      props.connection,
      "model-settings",
      ["storage-models", principal()()],
      () => readModels(),
      { live: false, cacheable: (answer) => answer !== undefined },
    ),
  );
  const removalsRead = createMemo(() =>
    dataRead(
      props.connection,
      "folder-removals",
      [principal()()],
      () => readRemovals(),
      { live: false, cacheable: (answer) => answer !== undefined },
    ),
  );
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const visible = () => !disposed && props.visible !== false;
  let loading: Promise<void> | undefined;
  let refreshPending = false;
  const load = (): Promise<void> => {
    if (!visible()) return Promise.resolve();
    const settingsTask = settingsPage.load(settingsRead());
    void locationsPage.load(locationsRead());
    void modelsPage.load(modelsRead());
    refreshPending = true;
    loading ??= (async () => {
      try {
        do {
          refreshPending = false;
          await removalsPage.load(removalsRead());
        } while (refreshPending && visible());
      } finally {
        loading = undefined;
      }
    })();
    return settingsTask;
  };
  createEffect(
    on(
      () => props.connected,
      (connected) => {
        if (connected) {
          dataChanged(props.connection, folderData, { notify: false });
          void load();
        }
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    const connection = props.connection;
    useSignal(connection.principalGeneration)();
    generation++;
    loggedMounts.clear();
    loggedModelErrors.clear();
    clearDrawnOrder();
    setRetryView(undefined);
    setError("");
    setNotification(undefined);
    setOpenedModels([]);
    setOpenedOtherChildren([]);
    setBusy(false);
    setRestartPending(false);
    setRestartError(false);
    setConfirmRestart(false);
    setEditing(undefined);
    setFromModels(false);
    setLeaving(undefined);
    setDeleting(undefined);
    const baseSettings = engineMountSettingsRead(connection);
    onCleanup(retainStoreInvalidation(connection));
    onCleanup(
      watchData(baseSettings, () => {
        if (visible()) void load();
      }),
    );
    onCleanup(() => {
      generation++;
      cancelReads();
      clearDrawnOrder();
    });
    untrack(() => {
      void load();
    });
  });
  createEffect(
    on(
      () => props.visible !== false,
      (shown) => {
        if (shown) void load();
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    const request = props.focus;
    if (request === undefined) return;
    setFromModels(false);
    setEditing(
      request.hiddenModels
        ? "models"
        : request.addModelFolder
          ? "add-model"
          : undefined,
    );
  });
  const nested = () =>
    fromModels() && (editing() === "model" || editing() === "add-model");
  const close = (page: NonNullable<ReturnType<typeof editing>>) => {
    const back = nested();
    batch(() => {
      setFromModels(false);
      setEditing(back ? "models" : undefined);
    });
    if (page !== "order") {
      dataChanged(props.connection, folderData, { notify: false });
      void load();
    }
  };
  const perform = async (
    action: () => Promise<unknown>,
    notify = true,
    explainFailure = (cause: unknown) =>
      failureMessage(cause, message("request.storageSaveFailed")),
  ) => {
    if (busy()) return;
    const owner = generation;
    cancelReads();
    setBusy(true);
    setError("");
    setNotification(undefined);
    dataChanged(props.connection, "folder-removals");
    try {
      await action();
      dataChanged(props.connection, folderWrites, { notify: false });
      if (owner !== generation) return;
      clearDrawnOrder();
      setLeaving(undefined);
      await load();
      if (owner === generation && notify && !settingsPage.error())
        setNotification({ message: message("storagePanel.saved") });
    } catch (cause) {
      if (owner === generation) {
        if (cause instanceof RequestFailure && cause.status === 409) {
          dataChanged(props.connection, folderWrites, { notify: false });
          setError(message("storagePanel.settingsChanged"));
          await load();
        } else if (leaving()) {
          props.onFailure?.(
            cause instanceof RequestFailure
              ? (cause.serverMessage ?? cause.message)
              : String(cause),
          );
          const reason =
            cause instanceof RequestFailure && !leaving()?.saving
              ? new RequestFailure(cause.method, cause.path, cause.status)
              : cause;
          setError(
            failureMessage(reason, "").trim() ||
              message("request.reason.server"),
          );
        } else setError(explainFailure(cause));
      }
    } finally {
      if (owner === generation) setBusy(false);
    }
  };
  createEffect(() => {
    if (props.restartFailed && untrack(restartPending)) {
      setRestartPending(false);
      setRestartError(true);
    }
  });
  createEffect(() => {
    if (
      models() &&
      !settings()?.restartRequired &&
      !models()?.restartRequired
    ) {
      setRestartPending(false);
      setRestartError(false);
    }
  });
  const restart = async (confirmed = false) => {
    if (busy() || restartPending() || !models() || !props.onRestart) return;
    const owner = generation;
    setRestartPending(true);
    try {
      if (!confirmed && !props.restartFailed) {
        const hasWork = await engineHasRunningOrQueuedWork(props.connection);
        if (owner !== generation) return;
        if (hasWork) {
          setConfirmRestart(true);
          setRestartPending(false);
          return;
        }
      }
      setConfirmRestart(false);
      if (!(await props.onRestart())) throw new Error("Engine restart failed");
      if (owner === generation) await load();
    } catch (cause) {
      if (owner === generation) {
        props.onFailure?.(String(cause));
        setRestartError(true);
        setRestartPending(false);
      }
    }
  };
  const selected = () => settings()?.mounts ?? [];
  const all = () =>
    (
      locations()?.mounts.map((row) => ({
        ...selected().find((mount) => mount.id === row.id),
        ...row,
      })) ?? selected()
    ).filter(
      (row): row is MountDescriptor & { path?: string } =>
        row.mode !== undefined && row.state !== undefined,
    );
  const modelIds = createMemo(
    () => new Set(models()?.locations.flatMap((row) => row.mounts) ?? []),
  );
  const parentOf = (location: ModelSettingsState["locations"][number]) =>
    location.kind
      ? models()?.locations.find(
          (row) =>
            !row.kind &&
            normalizedPath(location.path).startsWith(
              `${normalizedPath(row.path)}/`,
            ) &&
            !normalizedPath(location.path)
              .slice(normalizedPath(row.path).length + 1)
              .includes("/"),
        )
      : undefined;
  const folders = () =>
    selected().filter(
      (row) => !modelIds().has(row.id) && row.source !== "shared-models",
    );
  const replacements = (id: string) =>
    folders().filter(
      (row) =>
        row.mode === "readwrite" &&
        !row.saveError &&
        row.id !== id &&
        row.state !== "failed",
    );
  const unusedCount = () => unusedPlaces().length;
  const path = (mount: MountDescriptor) =>
    all().find((row) => row.id === mount.id)?.path ?? mount.path;
  const disabled = () => busy() || settings()?.mountChangesAllowed !== true;
  const removal = (id: string) =>
    removalsPage.value()?.folders.find((folder) => folder.id === id);
  const removalBlocked = (folder: FolderRemovalPreview) =>
    !folder.writable
      ? message("storagePanel.delete.readOnly")
      : folder.usedBy.length
        ? message("storagePanel.delete.usedBy", {
            projects: folder.usedBy
              .map((project) => `"${project.name}"`)
              .join(", "),
          })
        : !folder.available
          ? message("storagePanel.delete.unavailable")
          : undefined;
  const deleteItems = (
    id: string,
    name = placeLabel(message, all().find((mount) => mount.id === id) ?? id),
    unused = false,
    location?: string,
  ): MenuEntry[] => {
    const folder = removal(id);
    const trackingOnly = !folder?.createdByProject || !folder.available;
    const reason =
      folder &&
      (trackingOnly
        ? folder.usedBy.length
          ? message("storagePanel.delete.usedBy", {
              projects: folder.usedBy
                .map((project) => `"${project.name}"`)
                .join(", "),
            })
          : undefined
        : removalBlocked(folder));
    return folder && (!trackingOnly || unused)
      ? [
          {
            label: message(
              trackingOnly
                ? "storagePanel.forget.action"
                : "storagePanel.delete.action",
            ),
            ...(trackingOnly
              ? { intent: "neutral" as const }
              : { icon: Trash2, intent: "remove" as const }),
            disabled: disabled(),
            ...(reason ? { disabledReason: reason } : {}),
            onSelect: () =>
              setDeleting({
                folder,
                name,
                trackingOnly,
                ...(location ? { location } : {}),
              }),
          },
        ]
      : [];
  };
  const counts = (ids: readonly string[]) =>
    ids
      .map((id) => all().find((row) => row.id === id))
      .filter((row): row is MountDescriptor => row !== undefined);
  const reading = (mounts: readonly MountDescriptor[]) => {
    const progress = mounts
      .filter((mount) => mount.state === "scanning")
      .flatMap((mount) => (mount.scanProgress ? [mount.scanProgress] : []));
    return progress.length === 0
      ? undefined
      : progress.reduce(
          (sum, row) => ({
            filesDone: sum.filesDone + row.filesDone,
            filesTotal: sum.filesTotal + row.filesTotal,
            bytesDone: sum.bytesDone + row.bytesDone,
            bytesTotal: sum.bytesTotal + row.bytesTotal,
            elapsedSeconds: Math.max(sum.elapsedSeconds, row.elapsedSeconds),
            waitingForRun:
              sum.waitingForRun === true && row.waitingForRun === true,
          }),
          {
            filesDone: 0,
            filesTotal: 0,
            bytesDone: 0,
            bytesTotal: 0,
            elapsedSeconds: 0,
            waitingForRun: true,
          },
        );
  };
  const readingLabel = (progress: MountScanProgress) =>
    progress.waitingForRun
      ? message("storagePanel.waitingForRun")
      : message("storagePanel.reading", {
          done: progress.filesDone,
          total: progress.filesTotal,
        });
  const scan = (progress: MountScanProgress) => {
    const bytes = formatByteProgress(progress.bytesDone, progress.bytesTotal);
    return (
      <Show when={!progress.waitingForRun || progress.bytesTotal > 0}>
        <div class="dinkster-stack">
          <ProductProgress
            label={readingLabel(progress)}
            value={
              progress.bytesTotal > 0
                ? progress.bytesDone / progress.bytesTotal
                : undefined
            }
          />
          <span class="dinkster-metadata">
            {message("storagePanel.bytesRead", {
              done: bytes.received,
              total: bytes.total,
            })}
          </span>
        </div>
      </Show>
    );
  };
  const folderBytes = (mounts: readonly MountDescriptor[]) => {
    const folders = new Set<string>();
    const files = new Set<string>();
    let total = 0;
    for (const mount of mounts) {
      const size = mount.folderSize;
      if (mount.state !== "ready" || size?.status !== "available")
        return undefined;
      if (folders.has(size.folder)) continue;
      folders.add(size.folder);
      total += size.bytes;
      for (const [file, bytes] of Object.entries(size.hardlinks ?? {})) {
        if (files.has(file)) total -= bytes;
        else files.add(file);
      }
    }
    return total;
  };
  const kinds = (ids: readonly string[]) => {
    const result = new Map<
      string,
      {
        count: number | undefined;
        mounts: MountDescriptor[];
        folders: Set<string>;
      }
    >();
    for (const row of counts(ids)) {
      const size =
        row.state === "ready" && row.folderSize?.status === "available"
          ? row.folderSize
          : undefined;
      if (row.entryCount === 0 && !size?.bytes) continue;
      const kind =
        row.kind === "model/upscale"
          ? "model/upscaler"
          : row.kind && Object.hasOwn(modelKindColorMap, row.kind)
            ? row.kind
            : "other";
      const value = result.get(kind) ?? {
        count: 0,
        mounts: [],
        folders: new Set<string>(),
      };
      result.set(kind, value);
      if (size && value.folders.has(size.folder)) continue;
      if (size) value.folders.add(size.folder);
      value.count =
        row.entryCount === undefined || value.count === undefined
          ? undefined
          : value.count + row.entryCount;
      value.mounts.push(row);
    }
    const groups = [...result].map(([kind, value]) => ({
      kind,
      count: value.count,
      bytes: folderBytes(value.mounts),
    }));
    const sized = groups.some((value) => value.bytes !== undefined);
    const theme = props.theme ?? "dark";
    const colors = canvasTypePaintForTheme(theme).typeColors;
    return groups
      .flatMap(({ kind, count, bytes }) =>
        count === undefined && bytes === undefined
          ? []
          : [
              {
                kind,
                label: message(`storagePanel.kind.${kind.split("/").at(-1)}`),
                count: count ?? 0,
                ...(sized
                  ? {
                      weight: bytes ?? 0,
                      value:
                        bytes === undefined
                          ? message("storagePanel.modelCount", {
                              count: count!,
                            })
                          : formatByteSize(bytes),
                    }
                  : {}),
                color:
                  kind === "other"
                    ? semanticTokensForTheme(theme).text.muted
                    : colors[modelKindColorMap[kind]!]!,
              },
            ],
      )
      .sort((left, right) =>
        left.kind === "other"
          ? 1
          : right.kind === "other"
            ? -1
            : (right.weight ?? right.count) - (left.weight ?? left.count) ||
              left.label.localeCompare(right.label),
      );
  };
  const setOutput = (mount: MountDescriptor) =>
    void perform(() => props.connection.selectOutputMount(mount.id));
  const setImports = (mount: MountDescriptor) =>
    void perform(() =>
      props.connection.api.mounts.project(
        selected().map((row) => row.id),
        settings()?.outputMount ?? null,
        mount.id,
      ),
    );
  const changeAccess = (id: string, mode: "read" | "readwrite") =>
    void perform(
      async () => {
        const connection = props.connection;
        const owner = generation;
        let current = settings()!;
        if (mode === "read" && id === current.outputMount) {
          if (!replacement()) return;
          await connection.selectOutputMount(replacement());
          if (owner !== generation) return;
          dataChanged(connection, folderWrites, { notify: false });
          await load();
          if (owner !== generation) return;
          if (settingsPage.error()) throw settingsPage.error();
          current = settings()!;
        }
        if (current.revision === undefined)
          throw new Error(message("request.storageLoadFailed"));
        await connection.api.mounts.access(id, mode, current.revision);
      },
      true,
      (cause) => {
        props.onFailure?.(
          cause instanceof RequestFailure
            ? (cause.serverMessage ?? cause.message)
            : String(cause),
        );
        return folderWriteFailureMessage(
          cause instanceof RequestFailure ? cause.folderErrorCode : undefined,
        );
      },
    );
  const useFolder = (id: string) =>
    void perform(() =>
      props.connection.api.mounts.project(
        [...selected().map((row) => row.id), id],
        settings()?.outputMount ?? null,
      ),
    );
  /** Puts `ids` into the slots they already hold in `all`, so rows the Order view does not show keep their places. */
  const reslot = <T,>(
    all: readonly T[],
    id: (row: T) => string,
    ids: readonly string[],
  ) => {
    const next = [...all];
    all
      .flatMap((row, index) => (ids.includes(id(row)) ? [index] : []))
      .forEach((slot, index) => {
        next[slot] = all.find((row) => id(row) === ids[index])!;
      });
    return next;
  };
  const orderModels = (ids: readonly string[]) => {
    const state = models()!;
    void perform(() =>
      props.connection.api.models.saveSettings(
        {
          ...state.settings,
          locations: reslot(state.settings.locations, (row) => row.id, ids),
        },
        state.revision,
      ),
    );
  };
  const orderMounts = (ids: readonly string[]) =>
    void perform(() =>
      props.connection.api.mounts.project(
        reslot(
          selected().map((row) => row.id),
          (id) => id,
          ids,
        ),
        settings()?.outputMount ?? null,
      ),
    );
  const leave = () => {
    const target = leaving();
    if (!target) return;
    if (target.saving) {
      changeAccess(target.id, "read");
      return;
    }
    if (target.model)
      void perform(() =>
        props.connection.api.models.projectLocation(target.id, false),
      );
    else {
      const output =
        target.id === settings()?.outputMount
          ? replacement()
          : (settings()?.outputMount ?? null);
      if (output === "") return;
      void perform(async () => {
        await props.connection.api.mounts.project(
          selected()
            .filter((row) => row.id !== target.id)
            .map((row) => row.id),
          output,
        );
        if (target.location)
          await props.connection.api.models.projectLocation(
            target.location,
            false,
          );
      });
    }
  };
  const retryMounts = async (ids: readonly string[]) => {
    if (busy()) return;
    const owner = generation;
    setRetryView({
      settings: settings(),
      locations: locations(),
      models: models(),
    });
    try {
      await perform(
        () => Promise.all(ids.map((id) => props.connection.api.mounts.retry(id))),
        false,
      );
    } finally {
      if (owner === generation) setRetryView(undefined);
    }
  };
  const readFailure = (
    folders: readonly string[],
    reason: string,
    ids: readonly string[],
  ) => (
    <ProductPanelMessage
      tone="warning"
      message={
        <>
          {reason}
          <Show when={folders.length}>
            <br />
            <code class="dinkster-mono" dir="ltr">
              {folders.join(", ")}
            </code>
          </Show>
        </>
      }
      action={
        <ProductRetryButton
          pending={busy()}
          disabled={settings()?.mountChangesAllowed !== true}
          onClick={() => retryMounts(ids)}
        />
      }
    />
  );
  const mountFailure = (mount: MountDescriptor) => (
    <Show when={mount.state === "failed"}>
      {readFailure([], folderFailureMessage(mount.errorCode), [mount.id])}
    </Show>
  );
  const modelCount = (ids: readonly string[]) => {
    const mounts = counts(ids);
    return mounts.length !== ids.length ||
      mounts.some((mount) => mount.entryCount === undefined)
      ? undefined
      : mounts.reduce((sum, mount) => sum + mount.entryCount!, 0);
  };
  const nestedOf = (location: ModelLocation) =>
    models()?.locations.filter((row) => parentOf(row)?.id === location.id) ??
    [];
  const modelMountsOf = (location: ModelLocation) => {
    const children = nestedOf(location);
    return [
      ...location.mounts.filter(
        (id) =>
          !children.some((child) => {
            const folder = all().find((row) => row.id === id)?.path;
            return (
              folder !== undefined &&
              normalizedPath(folder) === normalizedPath(child.path)
            );
          }),
      ),
      ...children.flatMap((child) => child.mounts),
    ];
  };
  // A model folder and a mount on the same folder are one place.
  const placesOf = (
    locations: readonly ModelLocation[],
    mounts: readonly MountDescriptor[],
  ): Place[] => {
    const paired = new Set<string>();
    const pairs = locations.map((location): Place => {
      const mount = mounts.find(
        (row) =>
          !paired.has(row.id) &&
          path(row) !== undefined &&
          normalizedPath(path(row)!) === normalizedPath(location.path),
      );
      if (!mount) return { location };
      paired.add(mount.id);
      return { location, mount };
    });
    return [
      ...pairs,
      ...mounts
        .filter((row) => !paired.has(row.id))
        .map((mount): Place => ({ mount })),
    ];
  };
  const placeName = (place: Place) =>
    placeLabel(message, place.location?.id ?? place.mount!);
  const placeBytes = (place: Place) => {
    const size =
      place.mount?.state === "ready" &&
      place.mount.folderSize?.status === "available"
        ? place.mount.folderSize.bytes
        : undefined;
    if (size !== undefined || !place.location) return size;
    const ids = modelMountsOf(place.location);
    const mounts = counts(ids);
    return mounts.length === ids.length ? folderBytes(mounts) : undefined;
  };
  const placeFiles = (place: Place) => {
    const size =
      place.mount?.state === "ready" &&
      place.mount.folderSize?.status === "available"
        ? place.mount.folderSize
        : undefined;
    if (place.mount) return size?.files;
    if (!place.location) return undefined;
    const ids = modelMountsOf(place.location);
    const mounts = counts(ids);
    const folders = new Set<string>();
    if (mounts.length !== ids.length) return undefined;
    let total = 0;
    for (const mount of mounts) {
      const size = mount.folderSize;
      if (
        mount.state !== "ready" ||
        size?.status !== "available" ||
        size.files === undefined
      )
        return undefined;
      if (folders.has(size.folder)) continue;
      folders.add(size.folder);
      total += size.files;
    }
    return total;
  };
  // Places of equal or unknown size keep the engine's order, which is the mounts' preference order.
  const bySize = (places: readonly Place[]) =>
    places
      .map((place) => ({ place, bytes: placeBytes(place) }))
      .sort((left, right) => (right.bytes ?? -1) - (left.bytes ?? -1))
      .map((row) => row.place);
  const placeKey = (place: Place) =>
    place.mount ? `mount:${place.mount.id}` : `model:${place.location!.id}`;
  const places = createMemo(() =>
    placesOf(
      models()?.locations.filter((row) => !parentOf(row)) ?? [],
      [
        ...selected(),
        ...all().filter(
          (row) => !selected().some((chosen) => chosen.id === row.id),
        ),
      ].filter(
        (row) => !modelIds().has(row.id) && row.source !== "shared-models",
      ),
    ),
  );
  const placeUsed = (place: Place) =>
    place.location?.enabled ||
    selected().some((row) => row.id === place.mount?.id);
  const usedPlaces = createMemo(() => {
    const current = bySize(places().filter(placeUsed));
    if (drawnUsedKeys.length === 0) return current;
    const byKey = new Map(current.map((place) => [placeKey(place), place]));
    const kept: Place[] = [];
    const seen = new Set<string>();
    for (const key of drawnUsedKeys) {
      const place = byKey.get(key);
      if (!place) continue;
      kept.push(place);
      seen.add(key);
    }
    for (const place of current) {
      const key = placeKey(place);
      if (!seen.has(key)) kept.push(place);
    }
    return kept;
  });
  createEffect(() => {
    const keys = usedPlaces().map(placeKey);
    if (keys.length === 0) return;
    if (drawnUsedKeys.length > 0) {
      const present = new Set(keys);
      const next = drawnUsedKeys.filter((key) => present.has(key));
      const seen = new Set(next);
      for (const key of keys) if (!seen.has(key)) next.push(key);
      drawnUsedKeys = next;
      return;
    }
    if (pinTimer === undefined) {
      pinTimer = setTimeout(() => {
        pinTimer = undefined;
        drawnUsedKeys = usedPlaces().map(placeKey);
      }, 0);
    }
  });
  const usedPlaceByKey = createMemo(
    () => new Map(usedPlaces().map((place) => [placeKey(place), place])),
  );
  const usedPlaceKeys = createMemo(() => usedPlaces().map(placeKey));
  const unusedPlaces = createMemo(() =>
    bySize(places().filter((place) => !placeUsed(place))),
  );
  const unusedPlaceByKey = createMemo(
    () => new Map(unusedPlaces().map((place) => [placeKey(place), place])),
  );
  const unusedPlaceKeys = createMemo(() => unusedPlaces().map(placeKey));
  const placeColor = (index: number) =>
    canvasTypePaintForTheme(props.theme ?? "dark").typeColors[
      placePalette[index % placePalette.length]!
    ]!;
  const placeTotal = () => {
    const places = usedPlaces();
    const sizes = places.map(placeBytes);
    return sizes.every((size) => size !== undefined)
      ? message("storagePanel.total", {
          size: formatByteSize(sizes.reduce((sum, size) => sum + size!, 0)),
          count: places.length,
        })
      : message("storagePanel.placeCount", { count: places.length });
  };
  const placeBar = () =>
    usedPlaces().map((place, index) => {
      const bytes = placeBytes(place);
      return {
        label: placeName(place),
        count: placeFiles(place) ?? 0,
        weight: bytes ?? 0,
        value: bytes === undefined ? "" : formatByteSize(bytes),
        color: placeColor(index),
      };
    });
  // Read changing details inside the confirmation so refreshes keep its open choices.
  const removalQuestion = (id: () => string, model: boolean, name: () => string) => (
    <ProductConfirmation
      title={message(
        leaving()?.saving
          ? "storagePanel.stopSavingTitle"
          : "projectFolders.removeTitle",
        { folder: name() },
      )}
      consequence={
        !model &&
        id() === settings()?.outputMount &&
        replacements(id()).length === 0
          ? ""
          : message(
              leaving()?.saving
                ? "storagePanel.stopSavingNotice"
                : "projectFolders.removeNotice",
            )
      }
      actionIcon={Trash2}
      actionLabel={message(
        leaving()?.saving
          ? "storagePanel.stopSavingAction"
          : "projectFolders.remove",
      )}
      intent={leaving()?.saving ? "remove" : "neutral"}
      surface="inherit"
      pending={busy()}
      disabled={
        !model &&
        id() === settings()?.outputMount &&
        !replacements(id()).some((row) => row.id === replacement())
      }
      onCancel={() => {
        setError("");
        setLeaving(undefined);
      }}
      onConfirm={leave}
    >
      <Show
        when={!model && id() === settings()?.outputMount}
        fallback={
          <Show when={error()}>
            <ProductFieldError>
              {message(
                leaving()?.saving
                  ? "storagePanel.accessFailed"
                  : "storagePanel.stopFailed",
                { folder: name(), reason: error() },
              )}
            </ProductFieldError>
          </Show>
        }
      >
        <Show
          when={replacements(id()).length > 0}
          fallback={
            <p class="dinkster-description">
              {message("storagePanel.noReplacement")}
            </p>
          }
        >
          <ProductField
            label={message("storagePanel.replacement")}
            error={
              error()
                ? message(
                    leaving()?.saving
                      ? "storagePanel.accessFailed"
                      : "storagePanel.stopFailed",
                    { folder: name(), reason: error() },
                  )
                : ""
            }
          >
            {(attributes) => (
              <ProductSelect
                {...attributes}
                value={replacement()}
                disabled={busy()}
                options={[
                  {
                    label: message("storagePanel.chooseMount"),
                    value: "",
                    disabled: true,
                  },
                  ...replacements(id()).map((row) => ({
                    label: placeName({ mount: row }),
                    value: row.id,
                  })),
                ]}
                onChange={setReplacement}
              />
            )}
          </ProductField>
        </Show>
      </Show>
    </ProductConfirmation>
  );
  const placeTitle = (place: Place, color: string | undefined) => (
    <span class="storage-place-title">
      <Show when={color}>
        {(fill) => (
          <svg
            class="storage-place-color"
            aria-hidden="true"
            width="8"
            height="8"
          >
            <rect width="100%" height="100%" rx="2" fill={fill()} />
          </svg>
        )}
      </Show>
      <strong>{placeName(place)}</strong>
    </span>
  );
  const placeFacts = (place: () => Place) => {
    const knownPath = () =>
      place().location?.path ??
      (place().mount ? path(place().mount!) : undefined);
    return (
      <span class="storage-place-facts">
        <Show
          when={knownPath()}
          fallback={
            <Show
              when={
                place().mount &&
                locations() === undefined &&
                (locationsPage.pending() || locationsPage.error() !== undefined)
              }
            >
              <span class="storage-folder-path dinkster-description">
                {locationsPage.pending()
                  ? message("storagePanel.readingPath")
                  : "\u00a0"}
              </span>
            </Show>
          }
        >
          {(value) => <FolderPath value={value()} />}
        </Show>
        <Show when={placeFiles(place()) !== undefined}>
          <span class="storage-place-files">
            {message("storagePanel.files", { count: placeFiles(place())! })}
          </span>
        </Show>
      </span>
    );
  };
  const placeDescription = (place: () => Place) => {
    const location = () => place().location;
    const mount = () => place().mount;
    const readOnly = () =>
      location()?.mode === "read" || mount()?.mode === "read";
    const availableSpace = () => {
      const space = location()?.space;
      return space?.status === "available" ? space : undefined;
    };
    return (
      <span class="storage-folder-description">
        {placeFacts(place)}
        <Show
          when={
            mount() &&
            !mount()!.saveError &&
            mount()!.id === settings()?.outputMount
          }
        >
          <span class="storage-folder-role">
            <ProductIcon icon={Check} />
            {message("storagePanel.saves")}
          </span>
        </Show>
        <Show when={mount() && mount()!.id === locations()?.importMount}>
          <span class="storage-folder-role">
            <ProductIcon icon={Upload} />
            {message("storagePanel.imports")}
          </span>
        </Show>
        <Show
          when={
            location() && models()?.settings.downloadLocation === location()!.id
          }
        >
          <span class="storage-folder-role">
            <ProductIcon icon={Download} />
            {message("storagePanel.downloads")}
            <Show when={availableSpace()}>
              {(space) => (
                <>
                  {" "}
                  -{" "}
                  {message("modelDownloads.free", {
                    size: formatByteSize(space().freeBytes),
                  })}
                </>
              )}
            </Show>
          </span>
        </Show>
        <Show when={readOnly()}>
          <span class="storage-folder-role">
            <ProductIcon icon={Lock} />
            {message("storagePanel.readOnly")}
          </span>
        </Show>
        <Show when={mount() && removal(mount()!.id)?.usedBy.length === 0}>
          <span class="storage-folder-role">
            {message("storagePanel.delete.notUsed")}
          </span>
        </Show>
        <Show
          when={
            mount() && !["ready", "failed", "scanning"].includes(mount()!.state)
          }
        >
          <span>{mount()!.state}</span>
        </Show>
      </span>
    );
  };
  const mountStatus = (mount: MountDescriptor) => (
    <>
      {mountFailure(mount)}
      <Show when={mount.saveError}>
        <ProductNotice
          tone="warning"
          action={
            <ProductRetryButton
              pending={busy() || mount.state === "scanning"}
              disabled={settings()?.mountChangesAllowed !== true}
              onClick={() => retryMounts([mount.id])}
            />
          }
        >
          {folderWriteFailureMessage(mount.saveErrorCode)}
        </ProductNotice>
      </Show>
    </>
  );
  const mountItems = (
    mount: MountDescriptor,
    location?: ModelLocation,
  ): MenuEntry[] => [
    ...(mount.mode === "readwrite" &&
    !mount.saveError &&
    mount.state !== "failed" &&
    mount.id !== settings()?.outputMount
      ? [
          {
            label: message("storagePanel.saveHere"),
            disabled: disabled(),
            onSelect: () => setOutput(mount),
          },
        ]
      : []),
    ...(mount.mode === "readwrite" &&
    !mount.saveError &&
    mount.state !== "failed" &&
    mount.id !== locations()?.importMount &&
    selected().some((row) => row.id === mount.id)
      ? [
          {
            label: message("storagePanel.importHere"),
            disabled: disabled(),
            onSelect: () => setImports(mount),
          },
        ]
      : []),
    {
      label: message("storagePanel.readOnly"),
      checked: mount.mode === "read",
      disabled: disabled() || settings()?.revision === undefined,
      onSelect: () => {
        if (mount.mode === "read") changeAccess(mount.id, "readwrite");
        else if (mount.id === settings()?.outputMount) {
          setReplacement("");
          setLeaving({ id: mount.id, model: false, saving: true });
        } else changeAccess(mount.id, "read");
      },
    },
    ...(!mount.saveError && mount.state !== "failed"
      ? [
          {
            label: message("common.refresh"),
            icon: RotateCw,
            disabled: disabled() || mount.state === "restart-required",
            onSelect: () => {
              void perform(() => props.connection.api.mounts.retry(mount.id));
            },
          },
        ]
      : []),
    "separator",
    {
      label: message("projectFolders.remove"),
      intent: "remove",
      disabled: disabled(),
      onSelect: () => {
        setReplacement("");
        setLeaving({
          id: mount.id,
          model: false,
          ...(location?.enabled && location.visibility !== "always-on"
            ? { location: location.id }
            : {}),
        });
      },
    },
    ...deleteItems(mount.id, placeLabel(message, location?.id ?? mount)),
  ];
  const modelRow = (
    location: () => ModelLocation,
    mount: () => MountDescriptor | undefined,
    color: () => string | undefined,
    used: boolean,
  ): JSX.Element => {
    const place = (): Place => {
      const row = mount();
      return row
        ? { location: location(), mount: row }
        : { location: location() };
    };
    // The question asks for a choice; a reading's progress must not rebuild it.
    const removalId = createMemo(() => mount()?.id);
    const removalName = createMemo(() => placeName(place()));
    const opened = () => openedModels().includes(location().id);
    const setOpened = (value: boolean) =>
      setOpenedModels((ids) =>
        value
          ? [...new Set([...ids, location().id])]
          : ids.filter((id) => id !== location().id),
      );
    const observationKey = () =>
      JSON.stringify([location().id, location().path]);
    const childPage = createPageLoad<ModelLocationChildren>();
    const children = childPage.value;
    const childrenError = childPage.error;
    const [discoveryRead, setDiscoveryRead] = createSignal(0);
    const nested = () => nestedOf(location());
    const modelMounts = () => modelMountsOf(location());
    createEffect(() => {
      const state = models();
      const connection = props.connection;
      discoveryRead();
      if (!opened() || !state || location().kind) return;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      untrack(() => {
        void childPage.load(
          dataRead(
            connection,
            "model-location-children",
            [principal()(), location().id, location().path, state.revision],
            async () => {
              const result = await connection.api.models.locationChildren(
                location().id,
                state.revision,
                controller.signal,
              );
              controller.signal.throwIfAborted();
              return result;
            },
            {
              live: false,
              cacheable: (answer) => answer.children.status !== "unavailable",
            },
          ),
        );
      });
    });
    const otherChildren = () => {
      const observed = children()?.children;
      return observed && observed.status !== "unavailable"
        ? observed.entries.filter(
            (entry) =>
              entry.state !== "symlink" &&
              (entry.kinds.length === 0 || entry.state === "unavailable"),
          )
        : [];
    };
    const assigned = (name: string) =>
      nested().find(
        (row) =>
          normalizedPath(row.path) ===
          `${normalizedPath(location().path)}/${name}`,
      );
    const assign = (name: string, kind: string) => {
      const state = models();
      if (
        busy() ||
        !state?.changesAllowed ||
        children()?.revision !== state.revision ||
        name === "." ||
        name === ".." ||
        /[/\\]/.test(name)
      )
        return;
      let id = `${location().id}-${name.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
      const base = id;
      for (
        let suffix = 2;
        state.settings.locations.some((row) => row.id === id);
        suffix++
      )
        id = `${base}-${suffix}`;
      void perform(
        () =>
          props.connection.api.models.saveSettings(
            {
              ...state.settings,
              locations: [
                ...state.settings.locations,
                {
                  id,
                  path: `${normalizedPath(location().path)}/${name}`,
                  kind,
                  mode: location().mode,
                  visibility: location().visibility,
                },
              ],
            },
            state.revision,
          ),
        false,
      );
    };
    const unassign = (name: string) => {
      const state = models();
      const child = assigned(name);
      if (busy() || !state?.changesAllowed || !child) return;
      void perform(
        () =>
          props.connection.api.models.saveSettings(
            {
              ...state.settings,
              locations: state.settings.locations.filter(
                (row) => row.id !== child.id,
              ),
              downloadLocation:
                state.settings.downloadLocation === child.id
                  ? null
                  : state.settings.downloadLocation,
            },
            state.revision,
          ),
        false,
      );
    };
    createEffect(() => {
      if (props.focus?.modelLocationId === location().id) setOpened(true);
    });
    const failures = createMemo(() => {
      const groups = new Map<
        string,
        {
          folders: string[];
          ids: string[];
          errorCode: MountDescriptor["errorCode"];
        }
      >();
      const base = location().path.replaceAll("\\", "/").replace(/\/+$/, "");
      for (const mount of counts(modelMounts()).filter(
        (row) => row.state === "failed",
      )) {
        const reason = folderFailureMessage(mount.errorCode);
        const group = groups.get(reason) ?? {
          folders: [],
          ids: [],
          errorCode: mount.errorCode,
        };
        const folder = path(mount)?.replaceAll("\\", "/");
        const relative =
          folder === base
            ? undefined
            : folder?.startsWith(`${base}/`)
              ? folder.slice(base.length + 1)
              : (path(mount) ?? mount.id);
        if (relative !== undefined && !group.folders.includes(relative))
          group.folders.push(relative);
        group.ids.push(mount.id);
        groups.set(reason, group);
      }
      return [...groups.values()].map((group) => ({
        ...group,
        reason: folderFailureMessage(
          group.errorCode,
          undefined,
          group.folders.length || 1,
        ),
      }));
    });
    const disclosure = createMemo(() =>
      modelCount(modelMounts()) !== 0 ||
      (!location().kind &&
        (!children() ||
          childrenError() ||
          children()?.children.status === "unavailable" ||
          otherChildren().length > 0))
        ? {
            get expanded() {
              return opened();
            },
            onToggle: setOpened,
          }
        : {},
    );
    const progress = () =>
      reading([...counts(modelMounts()), ...(mount() ? [mount()!] : [])]);
    const size = () => placeBytes(place());
    const showModels = () => (
      <Show when={props.onOpenModels && modelCount(modelMounts()) !== 0}>
        <ProductButton
          density="panel"
          icon={Boxes}
          onClick={() => props.onOpenModels?.(location().id)}
        >
          {message("storagePanel.showModels")}
        </ProductButton>
      </Show>
    );
    const modelItems = (): MenuEntry[] => [
      ...(mount() && used
        ? [
            {
              label: message("storagePanel.openAssets"),
              onSelect: () => props.onOpenAssets(mount()!.id),
            },
          ]
        : []),
      {
        label: message("modelSettings.edit"),
        disabled: busy() || models()?.changesAllowed !== true,
        onSelect: () => {
          setEditModel(location().id);
          setEditing("model");
        },
      },
      ...(!used
        ? [
            {
              label: message("storagePanel.use"),
              intent: "add" as const,
              disabled: disabled(),
              onSelect: () => {
                void perform(async () => {
                  await props.connection.api.models.projectLocation(
                    location().id,
                    true,
                  );
                  if (mount() && !used)
                    await props.connection.api.mounts.project(
                      [...selected().map((row) => row.id), mount()!.id],
                      settings()?.outputMount ?? null,
                    );
                });
              },
            },
          ]
        : []),
      ...(location().mode === "readwrite" &&
      models()?.settings.downloadLocation !== location().id
        ? [
            {
              label: message("storagePanel.downloadHere"),
              disabled: disabled(),
              onSelect: () => {
                const state = models()!;
                void perform(() =>
                  props.connection.api.models.saveSettings(
                    { ...state.settings, downloadLocation: location().id },
                    state.revision,
                  ),
                );
              },
            },
          ]
        : []),
    ];
    const items = (): MenuEntry[] =>
      mount()
        ? [
            ...modelItems(),
            ...(used
              ? mountItems(mount()!, location())
              : deleteItems(
                  mount()!.id,
                  placeName(place()),
                  true,
                  location().id,
                )),
          ]
        : [
            ...modelItems(),
            ...(location().enabled && location().visibility !== "always-on"
              ? [
                  "separator" as const,
                  {
                    label: message("projectFolders.remove"),
                    disabled: disabled(),
                    onSelect: () =>
                      setLeaving({ id: location().id, model: true }),
                  },
                ]
              : []),
            ...(!location().enabled
              ? deleteItems(
                  `model:${location().id}`,
                  placeName(place()),
                  true,
                  location().id,
                )
              : []),
          ];
    const leavingHere = () =>
      mount()
        ? leaving()?.model === false &&
          leaving()?.id === mount()!.id &&
          !leaving()?.saving
        : leaving()?.model === true && leaving()?.id === location().id;
    const savingHere = () =>
      mount() !== undefined &&
      leaving()?.saving === true &&
      leaving()?.id === mount()!.id;
    return (
      <Show
        when={leavingHere() || savingHere()}
        fallback={
          <ProductListRow
            dataAttributes={{
              "data-model-location": location().id,
              "data-mount-id": mount()?.id,
            }}
            title={placeTitle(place(), color())}
            description={placeDescription(place)}
            descriptionOutsideAction
            trailing={
              <Show
                when={progress()}
                fallback={
                  <Show when={size() !== undefined}>
                    {formatByteSize(size()!)}
                  </Show>
                }
              >
                {(current) => <>{readingLabel(current())}</>}
              </Show>
            }
            {...disclosure()}
            status={
              location().readError !== undefined ||
              progress() ||
              counts(modelMounts()).some((row) => row.state === "failed") ||
              mount()?.state === "failed" ||
              mount()?.saveError ? (
                <>
                  <Show when={progress()}>
                    {(current) => <>{scan(current())}</>}
                  </Show>
                  <Show
                    when={location().readError !== undefined}
                    fallback={
                      <For each={failures()}>
                        {(group) =>
                          readFailure(group.folders, group.reason, group.ids)
                        }
                      </For>
                    }
                  >
                    {readFailure(
                      [],
                      folderFailureMessage(location().readErrorCode),
                      location().mounts,
                    )}
                  </Show>
                  <Show when={mount()}>{(row) => mountStatus(row())}</Show>
                </>
              ) : undefined
            }
            action={
              <ProductMenu
                icon={Ellipsis}
                iconOnly
                fill="quiet"
                label={message("storagePanel.actions", {
                  folder: placeName(place()),
                })}
                items={items()}
              />
            }
          >
            <Show when={location().kind}>
              <span class="dinkster-metadata">
                {kindLabel(location().kind!)}
              </span>
            </Show>
            <ProductCountStrip
              label={message("storagePanel.kinds")}
              segments={kinds(modelMounts())}
            />
            <Show when={!location().kind}>
              <Show
                when={
                  location().readError === undefined &&
                  failures().length === 0 &&
                  (childrenError() ||
                    children()?.children.status === "unavailable")
                }
              >
                <section
                  class="storage-other-children"
                  aria-label={message("storagePanel.otherChildren")}
                >
                  <ProductPanelMessage
                    tone="warning"
                    message={message("storagePanel.childrenUnavailable")}
                    action={
                      <ProductRetryButton
                        pending={childPage.pending()}
                        onClick={() => {
                          setDiscoveryRead((value) => value + 1);
                          return load();
                        }}
                      />
                    }
                  />
                </section>
              </Show>
              <Show
                when={
                  otherChildren().length > 0 &&
                  !childrenError() &&
                  location().readError === undefined
                }
              >
                <section
                  class="storage-other-children"
                  aria-label={message("storagePanel.otherChildren")}
                >
                  <ProductList
                    label={message("storagePanel.otherChildren")}
                    variant="plain"
                  >
                    <ProductListRow
                      title={message("storagePanel.unrecognizedChildren", {
                        count: otherChildren().length,
                      })}
                      expanded={openedOtherChildren().includes(
                        observationKey(),
                      )}
                      onToggle={(expanded) =>
                        setOpenedOtherChildren((keys) =>
                          expanded
                            ? [...keys, observationKey()]
                            : keys.filter((key) => key !== observationKey()),
                        )
                      }
                    >
                      <For each={otherChildren().map((entry) => entry.name)}>
                        {(name) => {
                          const entry = () =>
                            otherChildren().find((row) => row.name === name)!;
                          return (
                            <div
                              class="storage-child-row"
                              data-model-child={name}
                            >
                              <span class="dinkster-mono">{name}</span>
                              <Show
                                when={entry().state === "available"}
                                fallback={
                                  <span class="dinkster-metadata">
                                    {message("storagePanel.childUnavailable")}
                                  </span>
                                }
                              >
                                <Show
                                  when={assigned(name)}
                                  fallback={
                                    <ProductMenu
                                      label={message("storagePanel.setKind")}
                                      items={(children()?.knownKinds ?? [])
                                        .filter(
                                          (kind) => kind !== "model/upscale",
                                        )
                                        .map((kind) => ({
                                          label: kindLabel(kind),
                                          disabled:
                                            busy() ||
                                            models()?.changesAllowed !== true ||
                                            children()?.revision !==
                                              models()?.revision,
                                          onSelect: () => assign(name, kind),
                                        }))}
                                    />
                                  }
                                >
                                  {(child) => (
                                    <span class="storage-child-kind">
                                      <span>{kindLabel(child().kind!)}</span>
                                      <ProductButton
                                        density="panel"
                                        icon={Ban}
                                        disabled={
                                          busy() ||
                                          models()?.changesAllowed !== true
                                        }
                                        onClick={() => unassign(name)}
                                      >
                                        {message("storagePanel.notThisKind")}
                                      </ProductButton>
                                    </span>
                                  )}
                                </Show>
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                      {showModels()}
                    </ProductListRow>
                  </ProductList>
                </section>
              </Show>
            </Show>
            <Show
              when={
                otherChildren().length === 0 ||
                childrenError() ||
                location().readError !== undefined
              }
            >
              {showModels()}
            </Show>
          </ProductListRow>
        }
      >
        <li class="dinkster-row" data-model-location={location().id}>
          {removalId() === undefined
            ? removalQuestion(() => location().id, true, removalName)
            : removalQuestion(() => removalId()!, false, removalName)}
        </li>
      </Show>
    );
  };
  const folderRow = (
    mount: () => MountDescriptor,
    used: boolean,
    color: () => string | undefined,
  ) => {
    const place = (): Place => ({ mount: mount() });
    const size = () => placeBytes(place());
    return (
      <Show
        when={leaving()?.model === false && leaving()?.id === mount().id}
        fallback={
          <ProductListRow
            dataAttributes={{ "data-mount-id": mount().id }}
            title={placeTitle(place(), color())}
            {...(used
              ? { onActivate: () => props.onOpenAssets(mount().id) }
              : {})}
            description={placeDescription(place)}
            descriptionOutsideAction
            trailing={
              <Show
                when={reading([mount()])}
                fallback={
                  <Show when={size() !== undefined}>
                    {formatByteSize(size()!)}
                  </Show>
                }
              >
                {(progress) => <>{readingLabel(progress())}</>}
              </Show>
            }
            status={
              mount().state === "failed" ||
              mount().saveError ||
              reading([mount()]) ? (
                <>
                  {mountStatus(mount())}
                  <Show when={reading([mount()])}>
                    {(progress) => <>{scan(progress())}</>}
                  </Show>
                </>
              ) : undefined
            }
            action={
              <ProductMenu
                icon={Ellipsis}
                iconOnly
                fill="quiet"
                label={message("storagePanel.actions", {
                  folder: placeName(place()),
                })}
                items={
                  used
                    ? [
                        {
                          label: message("storagePanel.openAssets"),
                          onSelect: () => props.onOpenAssets(mount().id),
                        },
                        ...mountItems(mount()),
                      ]
                    : [
                        {
                          label: message("storagePanel.use"),
                          intent: "add",
                          disabled: disabled(),
                          onSelect: () => useFolder(mount().id),
                        },
                        ...deleteItems(mount().id, placeName(place()), true),
                      ]
                }
              />
            }
          />
        }
      >
        <li class="dinkster-row" data-mount-id={mount().id}>
          {removalQuestion(() => mount().id, false, () => placeName(place()))}
        </li>
      </Show>
    );
  };
  const keyedPlaceRow = (
    lookup: () => Place | undefined,
    color: () => string | undefined,
    used: boolean,
  ) => {
    // Every read returns new place objects, about once a second while a folder
    // is being read. Rebuilding an unchanged row would close its open menu.
    const sameJson = (previous: unknown, next: unknown) =>
      JSON.stringify(previous) === JSON.stringify(next);
    const current = createMemo(lookup, undefined, { equals: sameJson });
    const location = createMemo(() => current()?.location, undefined, {
      equals: sameJson,
    });
    const mount = createMemo(() => current()?.mount, undefined, {
      equals: sameJson,
    });
    const hasLocation = createMemo(() => location() !== undefined);
    return (
      <Show when={current()}>
        <Show
          when={hasLocation()}
          fallback={folderRow(() => current()!.mount!, used, color)}
        >
          {untrack(() => modelRow(() => location()!, mount, color, used))}
        </Show>
      </Show>
    );
  };
  // The model downloads folder is read first whatever its place in the list, so it is pinned at the top.
  const modelOrder = createMemo(() => {
    const download = models()?.settings.downloadLocation;
    const rows = usedPlaces()
      .filter((place) => place.location)
      .map(
        (place): OrderRow => ({
          id: place.location!.id,
          name: placeName(place),
          pinned: place.location!.id === download,
          size: placeBytes(place),
          detail: (
            <>
              {placeFacts(() => place)}
              <Show when={place.location!.id === download}>
                <span class="storage-folder-role">
                  <ProductIcon icon={Download} />
                  {message("storagePanel.downloads")}
                </span>
              </Show>
            </>
          ),
        }),
      );
    const order = models()?.locations.map((location) => location.id) ?? [];
    rows.sort(
      (left, right) => order.indexOf(left.id) - order.indexOf(right.id),
    );
    return [
      ...rows.filter((row) => row.pinned),
      ...rows.filter((row) => !row.pinned),
    ];
  });
  const otherOrder = createMemo(() =>
    places()
      .filter((place) => placeUsed(place) && !place.location)
      .map(
        (place): OrderRow => ({
          id: place.mount!.id,
          name: placeName(place),
          detail: placeFacts(() => place),
          size: placeBytes(place),
        }),
      ),
  );
  const orderPage = () => (
    <>
      <p class="dinkster-description">{message("storagePanel.orderNote")}</p>
      <Show when={modelOrder().length > 0}>
        <OrderList
          label={message("storagePanel.orderModelFolders")}
          rows={modelOrder()}
          disabled={busy() || models()?.changesAllowed !== true}
          moveLabel={(place) => message("storagePanel.orderMove", { place })}
          onReorder={orderModels}
        />
      </Show>
      <Show when={otherOrder().length > 0}>
        <OrderList
          label={message("storagePanel.orderOtherPlaces")}
          rows={otherOrder()}
          disabled={disabled()}
          moveLabel={(place) => message("storagePanel.orderMove", { place })}
          onReorder={orderMounts}
        />
      </Show>
    </>
  );
  const addItems = (): MenuEntry[] => [
    ...(models()?.changesAllowed
      ? [
          {
            label: message("storagePanel.addModelFolder"),
            disabled: busy(),
            onSelect: () => setEditing("add-model"),
          },
        ]
      : []),
    ...(settings()?.mountChangesAllowed
      ? [
          {
            label: message("storagePanel.addMount"),
            disabled: busy(),
            onSelect: () => setEditing("folders"),
          },
        ]
      : []),
  ];

  const hasKnown = () => settings() !== undefined || models() !== undefined;
  const headingStatus = () => {
    const settingsFailed =
      settingsPage.error() !== undefined && settings() === undefined;
    const modelsFailed =
      modelsPage.error() !== undefined &&
      !isAccessRefusal(modelsPage.error()) &&
      models() === undefined;
    const locationsFailed =
      locationsPage.error() !== undefined &&
      !isAccessRefusal(locationsPage.error()) &&
      locations() === undefined;
    if (settingsFailed || modelsFailed) {
      return (
        <ProductInlineProblem
          message={message("storagePanel.mountsFailed")}
          retryPending={
            settingsPage.pending() ||
            modelsPage.pending() ||
            locationsPage.pending()
          }
          onRetry={() => {
            if (settingsFailed) void settingsPage.load(settingsRead());
            if (modelsFailed) void modelsPage.load(modelsRead());
            if (locationsFailed) void locationsPage.load(locationsRead());
          }}
        />
      );
    }
    if (locationsFailed) {
      return (
        <ProductInlineProblem
          message={message("storagePanel.pathsFailed")}
          retryPending={locationsPage.pending()}
          onRetry={() => {
            void locationsPage.load(locationsRead());
          }}
        />
      );
    }
    if (
      (settingsPage.pending() && settings() === undefined) ||
      (modelsPage.pending() && models() === undefined)
    ) {
      return message("storagePanel.readingFolders");
    }
    return usedPlaces().length > 0 ? placeTotal() : "";
  };

  return (
    <div class="storage-folders" data-testid="storage-folders">
      <Show when={error() && !leaving()}>
        <ProductPanelMessage tone="error" message={error()} />
      </Show>
      <Show
        when={hasKnown()}
        fallback={
          <Show
            when={settingsPage.error()}
            fallback={
              <div class="dinkster-page-load-loading">
                <ProductLoading label={message("projectFolders.loading")} />
              </div>
            }
          >
            <ProductPanelMessage
              tone="error"
              message={message("panel.storageLoadFailed")}
              action={
                <ProductRetryButton
                  pending={settingsPage.pending() || modelsPage.pending()}
                  onClick={load}
                />
              }
            />
          </Show>
        }
      >
        <Show when={operatorNotice()}>
          <ProductNotice>{message("storagePanel.operatorOnly")}</ProductNotice>
        </Show>
        <Show when={settings() && !settings()!.mountChangesAllowed}>
          <ProductNotice>{message("projectFolders.disabled")}</ProductNotice>
        </Show>
        <ProductPanelNavigation
          forward={!!editing()}
          detail={() => {
            const editorPage = (editor: () => keyof typeof pageTitles) => (
              <PanelPage
                title={message(pageTitles[editor()])}
                from={message(nested() ? pageTitles.models : "storagePanel.title")}
                onBack={() => close(editor())}
              >
                <Show when={editor() === "order"}>{orderPage()}</Show>
                <Show when={editor() === "model" || editor() === "add-model"}>
                  <ModelSettings
                    variant="storage"
                    connection={props.connection}
                    backendUrl={props.backendUrl}
                    editLocation={editor() === "model" ? editModel() : undefined}
                    onFailure={props.onFailure}
                    onCancel={() => close(editor())}
                    onChanged={() => close(editor())}
                  />
                </Show>
                <Show when={editor() === "folders"}>
                  <MountFolderForm
                    variant="storage"
                    connection={props.connection}
                    backendUrl={props.backendUrl}
                    onFailure={props.onFailure}
                    onCancel={() => setEditing(undefined)}
                    onGranted={() => {
                      setEditing(undefined);
                      dataChanged(props.connection, mountData, { notify: false });
                      void load();
                    }}
                  />
                </Show>
              </PanelPage>
            );
            const editor = () => editing()!;
            return (
              <Show when={editing() === "models" || nested()} fallback={editorPage(editor)}>
                <ProductPanelNavigation forward={nested()} detail={() => editorPage(editor)}>
                  <PanelPage title={message(pageTitles.models)} from={message("storagePanel.title")} onBack={() => close("models")}>
                    <ModelSettings
                      connection={props.connection}
                      providerConnection={props.connection}
                      visibilityConnection={props.connection}
                      backendUrl={props.backendUrl}
                      focusHiddenModels={props.focus?.hiddenModels === true}
                      onChanged={() => {
                        dataChanged(props.connection, folderData, { notify: false });
                        void load();
                      }}
                      onAddFolder={() => {
                        setFromModels(true);
                        setEditing("add-model");
                      }}
                      onEditFolder={(id) => {
                        setFromModels(true);
                        setEditModel(id);
                        setEditing("model");
                      }}
                    />
                  </PanelPage>
                </ProductPanelNavigation>
              </Show>
            );
          }}
        >
            <>
              <Show
                when={
                  models() &&
                  (settings()?.restartRequired || models()?.restartRequired)
                }
              >
                <ProductPanelMessage
                  tone={restartError() ? "error" : "info"}
                  testId="storage-restart-required"
                  message={message(
                    restartError()
                      ? "storagePanel.restartFailed"
                      : "storagePanel.restart",
                  )}
                  action={
                    <Show when={props.onRestart}>
                      <ProductButton
                        density="panel"
                        icon={RefreshCw}
                        disabled={busy()}
                        pending={restartPending()}
                        onClick={() => {
                          void restart();
                        }}
                      >
                        {message("shell.engine.restart")}
                      </ProductButton>
                    </Show>
                  }
                />
              </Show>
              <Show when={confirmRestart()}>
                <EngineRestartConfirmation
                  onCancel={() => setConfirmRestart(false)}
                  onConfirm={() => {
                    void restart(true);
                  }}
                />
              </Show>
              <div class="storage-places-heading">
                <span class="dinkster-metadata">{headingStatus()}</span>
                <span class="storage-places-actions">
                  <Show when={usedPlaces().length > 1}>
                    <ProductButton
                      icon={ListOrdered}
                      onClick={() => setEditing("order")}
                    >
                      {message("storagePanel.order")}
                    </ProductButton>
                  </Show>
                  <Show when={addItems().length > 0}>
                    <ProductMenu
                      intent="add"
                      icon={Plus}
                      label={message("storagePanel.add")}
                      items={addItems()}
                      align="end"
                    />
                  </Show>
                </span>
              </div>
              <Show
                when={usedPlaces().length > 0}
                fallback={
                  <Show when={settings() && models()}>
                    <ProductPanelMessage
                      tone="empty"
                      message={message("storagePanel.noPlaces")}
                    />
                  </Show>
                }
              >
                <ProductCountStrip
                  label={message("storagePanel.places")}
                  segments={placeBar()}
                  legend={false}
                />
                <ProductList
                  label={message("storagePanel.places")}
                  variant="cards"
                >
                  <For each={usedPlaceKeys()}>
                    {(key, index) =>
                      keyedPlaceRow(
                        () => usedPlaceByKey().get(key),
                        () => placeColor(index()),
                        true,
                      )
                    }
                  </For>
                </ProductList>
              </Show>
              <Show when={unusedCount() > 0}>
                <ProductDisclosure
                  title={message("storagePanel.unused", {
                    count: unusedCount(),
                  })}
                >
                  <ProductList
                    label={message("storagePanel.unused", {
                      count: unusedCount(),
                    })}
                    variant="cards"
                  >
                    <For each={unusedPlaceKeys()}>
                      {(key) =>
                        keyedPlaceRow(
                          () => unusedPlaceByKey().get(key),
                          () => undefined,
                          false,
                        )
                      }
                    </For>
                  </ProductList>
                </ProductDisclosure>
              </Show>
            </>
        </ProductPanelNavigation>
      </Show>
      <Show when={deleting()}>
        {(selection) => (
          <DeleteFolderDialog
            folder={selection().folder}
            name={selection().name}
            connection={props.connection}
            trackingOnly={selection().trackingOnly}
            location={selection().location}
            blocked={removalBlocked}
            onCancel={() => setDeleting(undefined)}
            onDeleted={async (_folder, result) => {
              const owner = generation;
              const name = selection().name;
              const trackingOnly = selection().trackingOnly;
              setDeleting(undefined);
              dataChanged(
                props.connection,
                [...folderWrites, "model-location-children"],
                { notify: false },
              );
              await load();
              if (owner !== generation) return;
              setNotification({
                message: message(
                  result.removed
                    ? trackingOnly
                      ? "storagePanel.forget.done"
                      : "storagePanel.delete.done"
                    : "storagePanel.delete.remaining",
                  {
                    folder: name,
                    count: result.remainingFiles,
                  },
                ),
                ...(result.removed ? {} : { tone: "error" }),
              });
            }}
          />
        )}
      </Show>
      <ProductToast
        notification={notification()}
        onDismiss={() => setNotification(undefined)}
      />
    </div>
  );
}

type OrderRow = {
  readonly id: string;
  readonly name: string;
  readonly detail: JSX.Element;
  readonly size?: number | undefined;
  readonly pinned?: boolean;
};

/** One group of the Order view: rows move by dragging their handle or with the arrow keys on it. */
function OrderList(props: {
  readonly label: string;
  readonly rows: readonly OrderRow[];
  readonly disabled: boolean;
  readonly moveLabel: (place: string) => string;
  readonly onReorder: (ids: readonly string[]) => void;
}) {
  const movable = () =>
    props.rows.filter((row) => !row.pinned).map((row) => row.id);
  const [draft, setDraft] = createSignal<readonly string[]>();
  const [dragged, setDragged] = createSignal<string>();
  let grab = 0;
  // A dropped order shows until the saved order arrives, so rows do not jump back while it is saved.
  createEffect(() => {
    props.rows;
    if (untrack(dragged) === undefined) setDraft(undefined);
  });
  const order = () => draft() ?? movable();
  const row = (id: string) =>
    props.rows.find((candidate) => candidate.id === id)!;
  const handles = () => !props.disabled && movable().length > 1;
  const moved = (ids: readonly string[], id: string, index: number) => {
    const next = ids.filter((candidate) => candidate !== id);
    next.splice(Math.max(0, Math.min(index, next.length)), 0, id);
    return next;
  };
  const finish = () => {
    if (dragged() === undefined) return;
    list
      .querySelector<HTMLElement>("[data-dragging]")
      ?.style.removeProperty("translate");
    setDragged(undefined);
    const next = draft();
    if (next && next.join("\n") !== movable().join("\n")) props.onReorder(next);
    else setDraft(undefined);
  };
  let list!: HTMLUListElement;
  const item = (current: OrderRow, handle: JSX.Element) => (
    <li
      class="storage-order-row"
      data-order-id={current.id}
      data-pinned={current.pinned ? "" : undefined}
      data-dragging={dragged() === current.id ? "true" : undefined}
    >
      <span class="storage-order-handle">{handle}</span>
      <span class="storage-order-text">
        <span class="storage-order-title">
          <strong>{current.name}</strong>
          <Show when={current.size !== undefined}>
            <span class="dinkster-metadata storage-order-size">
              {formatByteSize(current.size!)}
            </span>
          </Show>
        </span>
        {current.detail}
      </span>
    </li>
  );
  return (
    <div class="storage-order-group">
      <h3 class="storage-order-heading">{props.label}</h3>
      <ul
        class="storage-order-list"
        aria-label={props.label}
        ref={list}
        onPointerMove={(event) => {
          const id = dragged();
          if (id === undefined) return;
          // Slots are read without the lifted row's transform.
          const top = list.getBoundingClientRect().top;
          const target = ([...list.children] as HTMLElement[])
            .filter((element) => element.dataset["pinned"] === undefined)
            .findIndex(
              (element) =>
                event.clientY < top + element.offsetTop + element.offsetHeight,
            );
          const next = moved(
            order(),
            id,
            target < 0 ? order().length - 1 : target,
          );
          if (next.join("\n") !== order().join("\n")) setDraft(next);
          const element = list.querySelector<HTMLElement>(
            `[data-order-id="${CSS.escape(id)}"]`,
          )!;
          // The lifted row follows the pointer from the slot it currently holds.
          element.style.translate = `0 ${event.clientY - grab - top - element.offsetTop}px`;
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
      >
        <For each={props.rows.filter((current) => current.pinned)}>
          {(current) => item(current, <ProductIcon icon={Download} />)}
        </For>
        <For each={order()}>
          {(id, index) =>
            item(
              row(id),
              <Show when={handles()}>
                <ProductIconButton
                  icon={GripVertical}
                  label={props.moveLabel(row(id).name)}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                      return;
                    event.preventDefault();
                    const next = moved(
                      order(),
                      id,
                      index() + (event.key === "ArrowUp" ? -1 : 1),
                    );
                    if (next.join("\n") === order().join("\n")) return;
                    setDraft(next);
                    props.onReorder(next);
                  }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.focus();
                    grab =
                      event.clientY -
                      event.currentTarget.closest("li")!.getBoundingClientRect()
                        .top;
                    list.setPointerCapture(event.pointerId);
                    setDragged(id);
                  }}
                />
              </Show>,
            )
          }
        </For>
      </ul>
    </div>
  );
}

export function storagePanel(context: {
  message: (key: string) => string;
  props: (surface: SurfaceContext) => ComponentProps<typeof StoragePanel>;
}): PanelDescriptor {
  return {
    id: "storage",
    get title() {
      return context.message("storagePanel.title");
    },
    icon: FolderOpen,
    get description() {
      return context.message("storagePanel.description");
    },
    get ariaLabel() {
      return context.message("storagePanel.title");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 29,
    toggleTestId: "storage-sidebar-toggle",
    component: (surface) => <StoragePanel {...context.props(surface)} />,
  };
}
