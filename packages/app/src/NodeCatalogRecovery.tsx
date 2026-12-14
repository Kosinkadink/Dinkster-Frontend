import { createSignal, onCleanup, Show } from "solid-js";
import Package from "lucide-solid/icons/package";
import Wrench from "lucide-solid/icons/wrench";
import {
  createPageLoad,
  ProductPageLoad,
  ProductRecoveryNotice,
} from "@dinkster/ui";
import {
  ProjectRevisionConflictError,
  type ProjectNeeds,
} from "@dinkster/client";
import type { AppState, Backend } from "./app-state.js";
import { activeProjectId } from "./projects.js";
import { useAppMessage } from "./locale.js";
import { failureMessage, pageLoadFailure } from "./request-failure.js";
import { invalidateProjectsStore } from "./data-invalidation.js";
import { engineProjectRead } from "./engine-reads.js";

export function NodeCatalogRecovery(props: {
  readonly app: AppState;
  readonly backend: Backend;
}) {
  const message = useAppMessage();
  const projectId = activeProjectId();
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const page = createPageLoad<ProjectNeeds>();
  const read = async () => {
    try {
      const needs = await props.backend.connection.projectNeeds(
        projectId,
        controller.signal,
      );
      if (needs.hasInstalledNodes === undefined)
        throw new Error(message("catalog.factsUnavailable"));
      return needs;
    } catch (cause) {
      const failure = pageLoadFailure(
        cause,
        message("catalog.factsUnavailable"),
      );
      if (failure.retryable)
        failure.message = message("catalog.factsUnavailable");
      throw failure;
    }
  };
  void page.load(read);
  const current = () =>
    !controller.signal.aborted &&
    activeProjectId() === projectId &&
    props.app.backends.get().includes(props.backend);
  const enable = async () => {
    const value = page.value();
    if (
      !value ||
      value.canWrite !== true ||
      busy() ||
      page.pending() ||
      !current()
    )
      return;
    setBusy(true);
    setError(undefined);
    try {
      const project = await engineProjectRead(
        props.backend.connection,
        projectId,
      )();
      if (!current()) return;
      try {
        await props.backend.connection.enableAllInstalledProjectPacks(
          projectId,
          project.revision,
          controller.signal,
        );
        invalidateProjectsStore(props.backend.connection, projectId);
      } catch (cause) {
        if (!(cause instanceof ProjectRevisionConflictError)) throw cause;
        if (!current()) return;
        invalidateProjectsStore(props.backend.connection, projectId);
        await engineProjectRead(props.backend.connection, projectId)();
        await page.load(read);
        if (current()) setError(message("catalog.projectChanged"));
        return;
      }
      if (!current()) return;
      await props.app.refreshBackendSchemas(props.backend);
      const state = props.backend.schemaState.get();
      if (current() && state.status === "error") setError(state.message);
    } catch (cause) {
      if (current())
        setError(
          failureMessage(
            cause,
            message("catalog.enableFailed", { reason: "" }).trim(),
          ),
        );
    } finally {
      if (current()) setBusy(false);
    }
  };
  return (
    <ProductPageLoad
      page={page}
      read={read}
      loadingLabel={message("catalog.loading")}
      inert={busy() && !!page.error()}
    >
      <Show when={page.value()}>
        {(value) => (
          <ProductRecoveryNotice
            message={message(
              value().hasInstalledNodes
                ? "catalog.noneEnabled"
                : "catalog.noneInstalled",
            )}
            {...(value().canWrite !== true
              ? {}
              : {
                  action: {
                    icon: value().hasInstalledNodes ? Package : Wrench,
                    label: message(
                      value().hasInstalledNodes
                        ? "catalog.enableAll"
                        : "catalog.setup",
                    ),
                    pending: busy() || page.pending(),
                    onSelect: () => {
                      if (value().hasInstalledNodes) void enable();
                      else props.app.nodeCatalogSetupRequested.set(true);
                    },
                  },
                })}
            {...(error() === undefined ? {} : { error: error()! })}
          />
        )}
      </Show>
    </ProductPageLoad>
  );
}
