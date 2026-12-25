import {
  createEffect,
  createMemo,
  createSignal as createSolidSignal,
  onCleanup,
  Show,
} from "solid-js";
import type { MessageParams } from "@dinkster/core";
import type { AppState, Backend } from "./app-state.js";
import { storagePanel } from "./StoragePanel.js";
import { backendsPanel } from "./BackendsPanel.js";
import { memoryPanel } from "./ResourcesPanel.js";
import { ProductEmptyState } from "./ProductSurfaces.js";
import { useSignal } from "./solid-adapter.js";
import { AssetsBody, assetsPanel } from "./AssetsBody.js";
import { activeProjectId } from "./projects.js";
import { DOCK_ZONE_IDS, type DockZoneId } from "./dock-layout.js";
import { setPanelOpen } from "./panel-location.js";

/** What the Storage, Assets, Backends and Resources panels read from the shell. */
export type BackendPanelsHost = {
  readonly app: AppState;
  readonly message: (key: string, params?: MessageParams) => string;
  readonly backends: () => readonly Backend[];
  readonly activeBackend: () => Backend;
  readonly zoneOpen: (zone: DockZoneId) => boolean;
  readonly zoneHasActive: (zone: DockZoneId, id: string) => boolean;
};

/**
 * The Storage, Assets, Backends and Resources panels, with the backend and
 * place each one is opened on: they open one another on a chosen backend.
 */
export function createBackendPanels(host: BackendPanelsHost) {
  const { app, message, backends, activeBackend, zoneOpen, zoneHasActive } =
    host;
  const [storageFocus, setStorageFocus] = createSolidSignal<{
    readonly id: string;
    readonly hiddenModels?: boolean;
    readonly modelLocationId?: string;
    readonly addModelFolder?: boolean;
  }>();
  const openStorage = (backend = activeBackend()): void => {
    setStorageFocus({ id: backend.id });
    app.modalPanel.set("");
    setPanelOpen(app.panels, app.dock, "storage", "left", true);
  };
  const storageRequest = useSignal(app.modelDownloads.storageOpenRequest);
  createEffect(() => {
    const request = storageRequest();
    if (request === undefined) return;
    const backend = backends().find((backend) => backend.id === request.id);
    if (backend !== undefined) {
      openStorage(backend);
      setStorageFocus(request);
    }
    app.modelDownloads.storageOpenRequest.set(undefined);
  });
  const openBackendSettings = (backend: Backend): void => {
    app.openSettings({ category: `backend:${backend.id}`, id: "" });
  };
  const unregisterStorageCommand = app.frontendDoors.command("storage.open", {
    get label() {
      return message("storagePanel.title");
    },
    run: () => openStorage(),
  });
  onCleanup(unregisterStorageCommand);
  const [assetsBackendId, setAssetsBackendId] = createSolidSignal<string>();
  const [assetFocus, setAssetFocus] = createSolidSignal<{ digest: string; name: string }>();
  const [assetsMountFocus, setAssetsMountFocus] = createSolidSignal<{
    readonly mountId: string;
  }>();
  const [assetsModelsFocus, setAssetsModelsFocus] = createSolidSignal<{
    readonly modelLocationId: string;
  }>();
  const activeAssetsBackendId = createMemo(() => activeBackend().id);
  createEffect(() => {
    activeAssetsBackendId();
    setAssetFocus(undefined);
    setAssetsBackendId(undefined);
    setAssetsMountFocus(undefined);
    setAssetsModelsFocus(undefined);
  });
  let assetsKindId: string | undefined;
  const AssetsPanelBody = () => {
    onCleanup(() => { setAssetsModelsFocus(undefined); setAssetFocus(undefined); });
    return (
      <Show
        when={
          backends().find((backend) => backend.id === assetsBackendId()) ??
          activeBackend()
        }
        keyed
      >
        {(backend) => {
          const project = activeProjectId();
          return backend.protocol === "dinkster" ? (
            <AssetsBody
              app={app}
              connection={backend.connection}
              fileFacts={backend.fileFacts}
              backendId={String(backend.id)}
              baseUrl={backend.baseUrl}
              backendLabel={backend.label}
              initialKindId={assetsKindId}
              onKindChange={(id) => {
                assetsKindId = id;
              }}
              onImported={(name) => app.showTransientStatus(message("assets.upload.success", { name }))}
              mountFocus={assetsMountFocus()}
              assetFocus={assetFocus()}
              modelsFocus={assetsModelsFocus()}
              onOpenStorage={() => openStorage(backend)}
              onAddModelFolder={() => {
                openStorage(backend);
                setStorageFocus({ id: backend.id, addModelFolder: true });
              }}
              modelDownloads={app.modelDownloads.modelDownloadJobsFor(backend, project)}
              onModelDownload={(job) => {
                const requirement = {
                  name: job.name,
                  kind: job.kind,
                  ...(job.digest === undefined
                    ? {}
                    : {
                        asset: {
                          digest: job.digest,
                          name: job.name,
                          size: job.size,
                          mediaType: "application/octet-stream",
                          virtualPath: job.file,
                        },
                      }),
                };
                app.modelDownloads.openModelDownloads(
                  backend,
                  [{ ...requirement, source: job.source }],
                  {
                    focusedModel: requirement,
                    stillCurrent: () =>
                      backends().includes(backend) &&
                      activeProjectId() === project,
                  },
                );
              }}
            />
          ) : (
            <ProductEmptyState
              title={message("shell.backend.assetsRequireNative")}
            />
          );
        }}
      </Show>
    );
  };
  const [resourcesBackend, setResourcesBackend] = createSolidSignal<{
    readonly id: string;
  }>();
  const [backendsFocus, setBackendsFocus] = createSolidSignal<{
    readonly id: string;
  }>();
  return {
    openStorage,
    showAsset(digest: string, name: string) {
      setAssetsBackendId(activeBackend().id);
      setAssetsMountFocus(undefined);
      setAssetsModelsFocus(undefined);
      setAssetFocus({ digest, name });
      setPanelOpen(app.panels, app.dock, "assets", "left", true);
    },
    setResourcesBackend,
    setBackendsFocus,
    panels: {
      assets: assetsPanel({ message, component: AssetsPanelBody }),
      storage: storagePanel({
        message,
        props: (surface) => ({
          app,
          get focusBackend() {
            return storageFocus();
          },
          activeBackend,
          get visible() {
            return (
              surface.placement === "floating" ||
              surface.placement === "window" ||
              DOCK_ZONE_IDS.some(
                (zone) => zoneOpen(zone) && zoneHasActive(zone, "storage"),
              )
            );
          },
          onOpenModels: (backend, modelLocationId) => {
            setAssetFocus(undefined);
            setAssetsBackendId(backend.id);
            setAssetsMountFocus(undefined);
            setAssetsModelsFocus({ modelLocationId });
            app.modalPanel.set("");
            setPanelOpen(app.panels, app.dock, "assets", "left", true);
          },
          onOpenAssets: (backend, mountId) => {
            setAssetFocus(undefined);
            setAssetsBackendId(backend.id);
            setAssetsMountFocus(
              mountId === undefined ? undefined : { mountId },
            );
            setPanelOpen(app.panels, app.dock, "assets", "left", true);
          },
        }),
      }),
      backends: backendsPanel({
        message,
        props: () => ({
          app,
          get activeBackendId() {
            return activeBackend().id;
          },
          get focusBackend() {
            return backendsFocus();
          },
          onOpenStorage: openStorage,
          onOpenSettings: openBackendSettings,
          onOpenResources: (backend) => {
            setResourcesBackend({ id: backend.id });
            setPanelOpen(app.panels, app.dock, "memory", "left", true);
          },
        }),
      }),
      memory: memoryPanel({
        message,
        props: () => ({
          get backends() {
            return backends();
          },
          get activeBackendId() {
            return activeBackend().id;
          },
          get focusBackend() {
            return resourcesBackend();
          },
        }),
      }),
    },
  };
}
