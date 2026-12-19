import {
  DINKSTER_GRAPH_FEATURE_PLACEMENT,
  type SchemaRegistry,
  type WorkerInfo,
} from "@dinkster/client";
import type { Signal } from "@dinkster/core";
import type { WorkerCatalogState } from "./app-state-persistence.js";

export interface WorkerCatalogBackendLike {
  readonly protocol: string;
  readonly registry: { readonly get: () => SchemaRegistry | undefined };
  readonly workerCatalog: Signal<WorkerCatalogState>;
  readonly connection: {
    readonly fetchWorkers?: () => Promise<readonly WorkerInfo[]>;
  };
}

export function syncWorkerCatalogReadiness(
  backend: WorkerCatalogBackendLike,
  registry: SchemaRegistry,
  requests: WeakMap<object, object>,
): void {
  requests.set(backend, {});
  if (
    backend.protocol !== "dinkster" ||
    !registry.graphFeatures?.includes(DINKSTER_GRAPH_FEATURE_PLACEMENT)
  ) {
    if (backend.workerCatalog.get().status !== "unsupported")
      backend.workerCatalog.set({ status: "unsupported" });
    return;
  }
  if (backend.workerCatalog.get().status !== "ready")
    backend.workerCatalog.set({ status: "ready", workers: [] });
}

export async function loadWorkerCatalogOnDemand(
  backend: WorkerCatalogBackendLike,
  requests: WeakMap<object, object>,
  isBackendActive: () => boolean,
  formatError: (error: unknown, fallback: string) => string,
): Promise<void> {
  const registry = backend.registry.get();
  const request = {};
  requests.set(backend, request);
  if (
    backend.protocol !== "dinkster" ||
    !registry?.graphFeatures?.includes(DINKSTER_GRAPH_FEATURE_PLACEMENT) ||
    backend.connection.fetchWorkers === undefined
  ) {
    if (backend.workerCatalog.get().status !== "unsupported")
      backend.workerCatalog.set({ status: "unsupported" });
    return;
  }
  if (backend.workerCatalog.get().status !== "ready")
    backend.workerCatalog.set({ status: "loading" });
  const current = (): boolean =>
    isBackendActive() && requests.get(backend) === request;
  await backend.connection.fetchWorkers().then(
    (workers) => {
      if (!current()) return;
      const prev = backend.workerCatalog.get();
      if (
        prev.status === "ready" &&
        JSON.stringify(prev.workers) === JSON.stringify(workers)
      )
        return;
      backend.workerCatalog.set({ status: "ready", workers });
    },
    (error: unknown) => {
      if (!current()) return;
      backend.workerCatalog.set({
        status: "error",
        message: formatError(error, "Workers could not be loaded."),
      });
    },
  );
}
