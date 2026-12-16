import { DASH, MODEL_VISIBILITY_ALWAYS_ON, MODEL_VISIBILITY_DEFAULT_ON, MODEL_VISIBILITY_OPT_IN } from '@dinkster/core/display-tokens'
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Eye from "lucide-solid/icons/eye";
import Folder from "lucide-solid/icons/folder";
import ExternalLink from "lucide-solid/icons/external-link";
import Pencil from "lucide-solid/icons/pencil";
import Trash2 from "lucide-solid/icons/trash-2";
import X from "lucide-solid/icons/x";
import Save from "lucide-solid/icons/save";
import Plus from "lucide-solid/icons/plus";
import {
  createSerialMutation,
  type DinksterConnection,
  type ModelFolderInspection,
  type ModelLocation,
  type ModelSettingsState,
} from "@dinkster/client";
import { ProductButton, ProductCheckbox } from "./ProductControls.js";
import { ProductField, ProductNotice } from "./ProductForm.js";
import { ProductSelect } from "./ProductSelect.js";
import { useAppMessage, useModelKindLabel } from "./locale.js";
import { placeLabel } from "./storage-places.js";
import { desktopFileBridge } from "./desktop-bridge.js";
import {
  ModelProvider,
  type ModelProviderConnection,
} from "./ModelProvider.js";
import { ModelLicenseSettings } from "./ModelLicenseSettings.js";
import { createFolderChooser } from "./ChooseFolder.js";
import {
  createPageLoad,
  seedStoreValue,
  PageLoadError,
  ProductInlineProblem,
  ProductReservedControl,
  ProductPageLoad,
  ProductButton as SharedButton,
  ProductField as SharedField,
  ProductPath,
  ProductPathInput,
  ProductSelect as SharedSelect,
  ProductSwitch,
  ProductTextInput as SharedInput,
  useProductStrings,
} from "@dinkster/ui";
import {
  failureMessage,
  folderFailureMessage,
  pageLoadFailure,
} from "./request-failure.js";
import { useSignal } from "./solid-adapter.js";
import {
  dataRead,
  dataChanged,
  watchData,
  retainStoreInvalidation,
} from "./data-invalidation.js";
import { engineModelSettingsRead } from "./engine-reads.js";

export function ModelSettings(props: {
  readonly connection: Pick<DinksterConnection, "fetchModelSettings" | "onMountsChanged" | "principalGeneration"> & {
    readonly api: {
      readonly models: Pick<DinksterConnection["api"]["models"], "saveSettings" | "projectLocation"> &
        Partial<Pick<DinksterConnection["api"]["models"], "inspectLocation" | "licenses" | "saveLicenses">>;
    };
  };
  readonly providerConnection?: ModelProviderConnection;
  readonly visibilityConnection?: ({ readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "unhideModel"> } });
  readonly backendUrl?: string;
  readonly onChanged?: () => void;
  readonly editLocation?: string | undefined;
  readonly focusHiddenModels?: boolean;
  readonly variant?: "storage";
  readonly onCancel?: () => void;
  readonly onFailure?: ((detail: string) => void) | undefined;
  /** Model management adds and edits folders on Storage's own pages. */
  readonly onAddFolder?: () => void;
  readonly onEditFolder?: (location: string) => void;
}) {
  const message = useAppMessage();
  const strings = useProductStrings();
  const kindLabel = useModelKindLabel();
  const folderName = (id: string) => placeLabel(message, id);
  // Only Storage's form chooses folders, so Model management does not read the places to choose from.
  const folderChooser = (
    untrack(() => props.variant) === "storage"
      ? createFolderChooser(() => props.backendUrl ?? "")
      : undefined
  )!;
  const page = createPageLoad<ModelSettingsState | undefined>();
  const native = createPageLoad<boolean>();
  const state = page.value;
  const nativeChoice = () => native.value() === true;
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [id, setId] = createSignal("");
  const [path, setPath] = createSignal("");
  const [kind, setKind] = createSignal("");
  const [writable, setWritable] = createSignal(false);
  const [visibility, setVisibility] =
    createSignal<ModelLocation["visibility"]>("always-on");
  const [removing, setRemoving] = createSignal<string>();
  const [editing, setEditing] = createSignal<string>();
  const [providerPending, setProviderPending] = createSignal(true);
  const [licensesPending, setLicensesPending] = createSignal(true);
  let editRevision = "";
  const resetForm = () => {
    setEditing(undefined);
    setId("");
    setPath("");
    setKind("");
    setWritable(false);
    setVisibility("always-on");
  };
  const startEdit = (location: ModelLocation, revision: string) => {
    setEditing(location.id);
    editRevision = revision;
    setId(location.id);
    setPath(location.path);
    setKind(location.kind ?? "");
    setWritable(location.mode === "readwrite");
    setVisibility(location.visibility);
    setRemoving(undefined);
  };
  let generation = 0;
  let read = 0;
  const mutation = createSerialMutation();
  const readSettings = async () => {
    const request = ++read;
    const owner = generation;
    const current = () => owner === generation && request === read;
    try {
      const next = await engineModelSettingsRead(props.connection)();
      if (!current()) return page.value();
      if (state() === undefined && typeof props.editLocation === "string") {
        const location = next.settings.locations.find(
          (row) => row.id === props.editLocation,
        );
        if (location) startEdit(location, next.revision);
      }
      setError("");
      return next;
    } catch (cause) {
      if (!current()) return page.value();
      throw pageLoadFailure(cause, message("request.settingsLoadFailed"));
    }
  };
  const principal = createMemo(() =>
    useSignal(props.connection.principalGeneration),
  );
  const settingsRead = createMemo(() => {
    principal()();
    const entity = engineModelSettingsRead(props.connection);
    return dataRead(
      entity.retained.owner,
      "model-settings",
      JSON.parse(entity.retained.key).slice(1),
      () => readSettings(),
      { live: false },
    );
  });
  const nativeRead = createMemo(() => {
    const backendUrl = props.backendUrl;
    const bridge = desktopFileBridge();
    const storage = props.variant === "storage";
    return dataRead(
      props.connection,
      "folder-capabilities",
      [principal()(), backendUrl, storage],
      async () => {
        if (storage || backendUrl === undefined || !bridge?.chooseDirectory)
          return false;
        try {
          return (
            await bridge.fileCapabilities(
              new URL(backendUrl || "/", window.location.href).href,
            )
          ).nativeFolderChoice;
        } catch (cause) {
          throw pageLoadFailure(cause, message("folders.choiceFailed"));
        }
      },
    );
  });
  const load = () => page.load(settingsRead());
  const refresh = () => {
    void native.load(nativeRead());
    void load();
  };
  createEffect(() => {
    const connection = props.connection;
    principal()();
    const backendUrl = props.backendUrl;
    generation++;
    read++;
    setBusy(false);
    setError("");
    setRemoving(undefined);
    resetForm();
    void backendUrl;
    const entity = engineModelSettingsRead(connection);
    onCleanup(retainStoreInvalidation(connection));
    dataChanged(connection, ["model-settings"], { notify: false });
    onCleanup(
      watchData(entity, () => {
        if (!busy()) void load();
      }),
    );
    onCleanup(() => {
      generation++;
      read++;
    });
    untrack(() => {
      refresh();
      const known = state();
      if (known && typeof props.editLocation === "string") {
        const location = known.settings.locations.find(
          (row) => row.id === props.editLocation,
        );
        if (location) startEdit(location, known.revision);
      }
    });
  });
  const perform = async (
    action: () => Promise<ModelSettingsState>,
  ): Promise<boolean> => {
    if (busy()) return false;
    const owner = generation;
    read++;
    setBusy(true);
    setError("");
    dataChanged(props.connection, ["model-settings", "mount-locations"], {
      notify: false,
    });
    return mutation.run(async () => {
      try {
        const next = await action();
        if (owner !== generation) return false;
        dataChanged(props.connection, ["model-settings", "mount-locations"], {
          notify: false,
        });
        const identity = settingsRead().retained;
        seedStoreValue(identity, next, { version: next.revision });
        await page.load(
          dataRead<ReturnType<typeof page.value>>(
            identity.owner,
            "model-settings",
            JSON.parse(identity.key).slice(1),
            async () => next,
            { live: false },
          ),
        );
        if (owner !== generation) return false;
        setRemoving(undefined);
        props.onChanged?.();
        return true;
      } catch (cause) {
        if (owner === generation)
          setError(
            props.variant === "storage"
              ? folderFailureMessage(cause, props.onFailure)
              : failureMessage(cause),
          );
        return false;
      } finally {
        if (owner === generation) setBusy(false);
      }
    });
  };
  const save = (
    locations: readonly ModelLocation[],
    downloadLocation = state()?.settings.downloadLocation ?? null,
  ) => {
    const current = state();
    if (!current) return Promise.resolve(false);
    return perform(() =>
      props.connection.api.models.saveSettings(
        { ...current.settings, locations, downloadLocation },
        current.revision,
      ),
    );
  };
  const update = (location: ModelLocation) => {
    const current = state();
    if (current)
      void save(
        current.settings.locations.map((row) =>
          row.id === location.id ? location : row,
        ),
      );
  };
  const remove = () => {
    const current = state();
    const target = removing();
    if (!current || !target) return;
    const locations = current.settings.locations.filter(
      (row) => row.id !== target,
    );
    void save(
      locations,
      current.settings.downloadLocation === target
        ? (locations.find((row) => row.mode === "readwrite")?.id ?? null)
        : current.settings.downloadLocation,
    );
  };
  const add = async () => {
    const current = state();
    if (!current) return;
    if (!current.changesAllowed) {
      setError(message("projectFolders.disabled"));
      return;
    }
    if (props.variant === "storage" && !editing())
      setId(
        nameFor(id()) ||
          nameFor(path().split(/[\\/]/).filter(Boolean).at(-1) ?? "") ||
          "models",
      );
    if (!id().trim()) return;
    if (editing() && !changed()) {
      props.onCancel?.();
      return;
    }
    if (editing() && current.revision !== editRevision) {
      setError(message("modelSettings.staleEdit"));
      return;
    }
    const previous = current.settings.locations.find(
      (row) => row.id === editing(),
    );
    // The Storage form does not show the stored name or kind; an edit keeps them as stored.
    const location: ModelLocation = {
      id: id().trim(),
      path: path().trim(),
      mode: writable() ? "readwrite" : "read",
      visibility:
        props.variant === "storage"
          ? visibility()
          : (previous?.visibility ?? "default-on"),
      ...(kind().trim() &&
      !(props.variant === "storage" && recognised().length > 0)
        ? { kind: kind().trim() }
        : {}),
    };
    const locations = editing()
      ? current.settings.locations.map((row) =>
          row.id === editing() ? location : row,
        )
      : [...current.settings.locations, location];
    // In Storage, turning on "Download new models into this folder" also makes it the download folder.
    const download =
      current.settings.downloadLocation === location.id && !writable()
        ? (locations.find((row) => row.mode === "readwrite")?.id ?? null)
        : props.variant === "storage" &&
            writable() &&
            previous?.mode !== "readwrite"
          ? location.id
          : (current.settings.downloadLocation ??
            (writable() ? location.id : null));
    if (await save(locations, download)) {
      const current = state()!;
      const location = current.settings.locations.find(
        (row) => row.id === props.editLocation,
      );
      if (location) startEdit(location, current.revision);
      else resetForm();
    }
  };
  const choose = async () => {
    if (busy() || !folderChooser.available()) return;
    const owner = generation;
    setBusy(true);
    setError("");
    try {
      const selected = await folderChooser.choose(path());
      if (owner === generation && selected) enterPath(selected);
    } catch (cause) {
      if (owner === generation)
        setError(failureMessage(cause, message("request.folderSelectFailed")));
    } finally {
      if (owner === generation) setBusy(false);
    }
  };
  const reveal = async (location: string) => {
    const bridge = desktopFileBridge();
    if (
      busy() ||
      native.pending() ||
      native.error() ||
      !nativeChoice() ||
      props.backendUrl === undefined ||
      !bridge?.revealModelLocation
    )
      return;
    const owner = generation;
    setBusy(true);
    setError("");
    try {
      await bridge.revealModelLocation(
        new URL(props.backendUrl || "/", window.location.href).href,
        location,
      );
    } catch (cause) {
      if (owner === generation) setError(failureMessage(cause));
    } finally {
      if (owner === generation) setBusy(false);
    }
  };
  const disabled = () => busy() || state()?.changesAllowed !== true;
  const changed = () => {
    const previous = state()?.settings.locations.find(
      (row) => row.id === editing(),
    );
    return (
      previous === undefined ||
      previous.path !== path().trim() ||
      (previous.kind ?? "") !== kind().trim() ||
      (previous.mode === "readwrite") !== writable() ||
      previous.visibility !== visibility()
    );
  };
  const visibilityOptions = () =>
    (["always-on", "default-on", "opt-in"] as const).map((value) => ({
      id: value,
      value,
      label: message(`modelSettings.${value}`),
    }));
  // Folder names are stored as ids: lowercase letters, digits and hyphens.
  const nameFor = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const enterPath = (value: string) => {
    setPath(value);
    setError("");
    if (props.variant !== "storage" || editing()) return;
    const stem =
      nameFor(value.split(/[\\/]/).filter(Boolean).at(-1) ?? "") || "models";
    const ids = new Set(state()?.settings.locations.map((row) => row.id));
    let next = stem;
    for (let suffix = 2; ids.has(next); suffix++) next = `${stem}-${suffix}`;
    setId(next);
  };
  // What the chosen folder holds, read before it is added. A failed request leaves it unknown.
  const [inspection, setInspection] = createSignal<ModelFolderInspection>();
  // An edit keeps the stored kind, so only a folder being added is read.
  createEffect(
    on(
      () =>
        [
          path().trim(),
          props.variant === "storage" && editing() === undefined,
        ] as const,
      ([target, adding]) => {
        setInspection(undefined);
        const inspect = props.connection.api.models.inspectLocation?.bind(
          props.connection.api.models,
        );
        if (!adding || !target || !inspect) return;
        const request = new AbortController();
        const timer = setTimeout(() => {
          inspect(target, request.signal).then(
            (result) => {
              if (!request.signal.aborted) setInspection(result);
            },
            () => undefined,
          );
        }, 250);
        onCleanup(() => {
          clearTimeout(timer);
          request.abort();
        });
      },
    ),
  );
  const listed = () => {
    const children = inspection()?.children;
    return children && children.status !== "unavailable"
      ? children.entries
      : undefined;
  };
  const recognised = () =>
    listed()
      ?.filter((row) => row.kinds.length > 0)
      .map((row) => row.name) ?? [];
  const unreadable = () => {
    const children = inspection()?.children;
    return (
      children?.status === "unavailable" && children.reason !== "unsupported"
    );
  };
  const needsKind = () => listed() !== undefined && recognised().length === 0;
  // While adding, the line under the folder is held empty until the folder is read, so the rows below never move when it arrives.
  // The line stays one line: when the names do not fit, they are cut short and the rest of the sentence, with its count, stays whole.
  const foundLine = () => {
    const names = recognised();
    const shown = (names.length > 3 ? names.slice(0, 3) : names).join(", ");
    const sentence = (value: string) =>
      names.length > 3
        ? message("storagePanel.foundInsideMore", {
            names: value,
            count: names.length - 3,
          })
        : message("storagePanel.foundInside", { names: value });
    const [before = "", after = ""] = sentence("\u{E000}").split("\u{E000}");
    return (
      <span class="model-folder-found">
        {before}
        <span>{shown}</span>
        {after}
      </span>
    );
  };
  const kindOptions = () =>
    [
      ...new Map(
        (inspection()?.knownKinds ?? []).map((value) => [
          kindLabel(value),
          value,
        ]),
      ).entries(),
    ]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([label, value]) => ({ value, label }));
  const canSubmit = () =>
    !busy() &&
    path().trim() !== "" &&
    !unreadable() &&
    !(needsKind() && !kind().trim());

  return (
    <Show
      when={props.variant === "storage"}
      fallback={
        <section
          class="runtime-settings project-folder-settings"
          data-testid="model-settings"
        >
          <div class="runtime-settings-body">
            <div class="runtime-settings-toolbar">
              <div>
                <p>{message("modelSettings.description")}</p>
              </div>
              <ProductButton
                icon={RotateCw}
                disabled={busy()}
                onClick={() => {
                  resetForm();
                  refresh();
                }}
              >
                {message("common.refresh")}
              </ProductButton>
            </div>
            <Show when={error()}>
              <ProductNotice tone="error">{error()}</ProductNotice>
            </Show>
            <Show when={props.providerConnection}>
              {(connection) => (
                <ModelProvider
                  connection={connection()}
                  onPendingChange={setProviderPending}
                  {...(props.backendUrl === undefined
                    ? {}
                    : { backendUrl: props.backendUrl })}
                  onChanged={() => {
                    dataChanged(props.connection, ["model-settings"], {
                      notify: false,
                    });
                    void load();
                    props.onChanged?.();
                  }}
                />
              )}
            </Show>
            <ProductPageLoad
              page={page}
              read={settingsRead()}
              loadingLabel={message("projectFolders.loading")}
            >
              <Show when={state()}>
                {(current) => (
                  <>
                    <p>{message("modelSettings.project")}</p>
                    <Show
                      when={
                        props.connection.api.models.licenses &&
                        props.connection.api.models.saveLicenses
                      }
                    >
                      <ModelLicenseSettings
                        connection={
                          props.connection as (Pick<DinksterConnection, "principalGeneration"> & { readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "licenses" | "saveLicenses"> } })
                        }
                        onPendingChange={setLicensesPending}
                      />
                    </Show>
                    <Show when={props.visibilityConnection}>
                      <section
                        data-testid="hidden-models"
                        ref={(element) => {
                          if (!props.focusHiddenModels) return;
                          const owner = generation;
                          let scrolled = false;
                          createEffect(() => {
                            if (props.providerConnection && providerPending())
                              return;
                            if (
                              props.connection.api.models.licenses &&
                              props.connection.api.models.saveLicenses &&
                              licensesPending()
                            )
                              return;
                            queueMicrotask(() => {
                              if (
                                !scrolled &&
                                owner === generation &&
                                element.isConnected
                              ) {
                                scrolled = true;
                                element.scrollIntoView({ block: "start" });
                              }
                            });
                          });
                        }}
                      >
                        <h4>{message("modelVisibility.title")}</h4>
                        <p>{message("modelVisibility.description")}</p>
                        <Show
                          when={current().hiddenModels?.length}
                          fallback={<p>{message("modelVisibility.empty")}</p>}
                        >
                          <ol class="project-folder-list">
                            <For each={current().hiddenModels}>
                              {(model) => (
                                <li>
                                  <div class="project-folder-facts">
                                    <strong>{model.name}</strong>
                                    <span>{model.kind}</span>
                                  </div>
                                  <ProductButton
                                    icon={Eye}
                                    disabled={disabled()}
                                    onClick={() =>
                                      void perform(() =>
                                        props.visibilityConnection!.api.models.unhideModel(
                                          model.identities[0]!,
                                        ),
                                      )
                                    }
                                  >
                                    {message("modelVisibility.show")}
                                  </ProductButton>
                                </li>
                              )}
                            </For>
                          </ol>
                        </Show>
                      </section>
                    </Show>
                    <Show when={!current().changesAllowed}>
                      <ProductNotice tone="warning">
                        {message("projectFolders.disabled")}
                      </ProductNotice>
                    </Show>
                    <Show when={current().restartRequired}>
                      <ProductNotice tone="warning">
                        {message("modelSettings.restart")}
                      </ProductNotice>
                    </Show>
                    <ProductField
                      controlId="model-download-location"
                      label={message("modelSettings.download")}
                      layout="stack"
                    >
                      <div class="dinkster-path-choice">
                        <ProductSelect
                          id="model-download-location"
                          selectedId={current().settings.downloadLocation ?? ""}
                          disabled={
                            disabled() ||
                            !current().settings.locations.some(
                              (row) => row.mode === "readwrite",
                            )
                          }
                          options={current()
                            .settings.locations.filter(
                              (row) => row.mode === "readwrite",
                            )
                            .map((row) => ({
                              id: row.id,
                              value: row.id,
                              label: folderName(row.id),
                              path: row.path,
                            }))}
                          onSelect={(option) =>
                            void save(
                              current().settings.locations,
                              option.value,
                            )
                          }
                        />
                        <Show
                          when={
                            current().settings.locations.find(
                              (row) =>
                                row.id === current().settings.downloadLocation,
                            )?.path
                          }
                        >
                          {(path) => <ProductPath plain value={path()} />}
                        </Show>
                      </div>
                    </ProductField>
                    <Show when={current().settings.downloadLocation === null}>
                      <ProductNotice tone="info">
                        {message("modelSettings.noDownload")}
                      </ProductNotice>
                    </Show>
                    <ol class="project-folder-list">
                      <For each={current().locations.map((row) => row.id)}>
                        {(locationId) => {
                          const location = () =>
                            current().locations.find(
                              (row) => row.id === locationId,
                            )!;
                          return (
                            <li data-model-location={locationId}>
                              <div class="project-folder-facts">
                                <strong>{folderName(locationId)}</strong>
                                <ProductPath value={location().path} />
                                <span>
                                  {location().kind
                                    ? message("modelSettings.kindFolder", {
                                        kind: kindLabel(location().kind!),
                                      })
                                    : message("modelSettings.layout")}{" "}
                                  {DASH}{" "}
                                  {message(
                                    location().mode === "read"
                                      ? "projectFolders.read"
                                      : "projectFolders.readwrite",
                                  )}
                                </span>
                                <Show when={!location().active}>
                                  <span>
                                    {message("modelSettings.inactive")}
                                  </span>
                                </Show>
                                <ProductField
                                  controlId={`model-visibility-${locationId}`}
                                  label={message("modelSettings.visibility")}
                                  layout="stack"
                                >
                                  <ProductSelect
                                    id={`model-visibility-${locationId}`}
                                    selectedId={location().visibility}
                                    disabled={disabled()}
                                    options={visibilityOptions()}
                                    onSelect={(option) =>
                                      update({
                                        id: locationId,
                                        path: location().path,
                                        mode: location().mode,
                                        visibility: option.value,
                                        ...(location().kind === undefined
                                          ? {}
                                          : { kind: location().kind! }),
                                      })
                                    }
                                  />
                                </ProductField>
                                <label class="project-folder-shared">
                                  <ProductCheckbox
                                    checked={location().enabled}
                                    disabled={
                                      disabled() ||
                                      location().visibility === "always-on"
                                    }
                                    ariaLabel={message(
                                      "modelSettings.enabled",
                                      { folder: folderName(locationId) },
                                    )}
                                    onChange={(enabled) =>
                                      void perform(() =>
                                        props.connection.api.models.projectLocation(
                                          locationId,
                                          enabled,
                                        ),
                                      )
                                    }
                                  />
                                  {message("modelSettings.enabled", {
                                    folder: folderName(locationId),
                                  })}
                                </label>
                              </div>
                              <div class="project-folder-actions">
                                <Show
                                  when={
                                    props.backendUrl !== undefined &&
                                    desktopFileBridge()?.revealModelLocation
                                  }
                                >
                                  <ProductReservedControl
                                    visible={nativeChoice()}
                                    fallback={
                                      <Show
                                        when={native.error()}
                                        fallback={
                                          <Show when={native.pending()}>
                                            <span role="status">
                                              {strings.loading}
                                            </span>
                                          </Show>
                                        }
                                      >
                                        {(error) => (
                                          <ProductInlineProblem
                                            message={error().message}
                                            retryPresentation="text"
                                            onRetry={
                                              !(
                                                error() instanceof PageLoadError
                                              ) ||
                                              (error() as PageLoadError)
                                                .retryable
                                                ? () => {
                                                    void native.load(
                                                      nativeRead(),
                                                    );
                                                  }
                                                : undefined
                                            }
                                            retryPending={native.pending()}
                                          />
                                        )}
                                      </Show>
                                    }
                                  >
                                    <ProductButton
                                      icon={ExternalLink}
                                      disabled={
                                        busy() ||
                                        native.pending() ||
                                        !!native.error()
                                      }
                                      onClick={() => void reveal(locationId)}
                                    >
                                      {message("modelSettings.reveal")}
                                    </ProductButton>
                                  </ProductReservedControl>
                                  <ProductReservedControl
                                    visible={nativeChoice() && !!native.error()}
                                  >
                                    <ProductInlineProblem
                                      message={
                                        native.error()?.message ??
                                        message("folders.choiceFailed")
                                      }
                                      retryPresentation="text"
                                      onRetry={() => {
                                        void native.load(nativeRead());
                                      }}
                                      retryPending={native.pending()}
                                      retryDisabled={
                                        native.error() instanceof
                                          PageLoadError &&
                                        !(native.error() as PageLoadError)
                                          .retryable
                                      }
                                    />
                                  </ProductReservedControl>
                                </Show>
                                <Show when={props.onEditFolder}>
                                  <ProductButton
                                    icon={Pencil}
                                    disabled={disabled()}
                                    onClick={() =>
                                      props.onEditFolder?.(locationId)
                                    }
                                  >
                                    {message("modelSettings.edit")}
                                  </ProductButton>
                                </Show>
                                <ProductButton
                                  icon={Trash2}
                                  disabled={disabled()}
                                  onClick={() => setRemoving(locationId)}
                                >
                                  {message("modelSettings.remove")}
                                </ProductButton>
                              </div>
                            </li>
                          );
                        }}
                      </For>
                    </ol>
                    <Show when={removing()}>
                      <div class="project-folder-removal">
                        <ProductNotice tone="warning">
                          {message("modelSettings.removeNotice", {
                            folder: folderName(removing()!),
                          })}
                        </ProductNotice>
                        <div class="project-folder-actions">
                          <ProductButton
                            icon={X}
                            disabled={busy()}
                            onClick={() => setRemoving(undefined)}
                          >
                            {message("projectFolders.cancel")}
                          </ProductButton>
                          <ProductButton
                            icon={Trash2}
                            variant="danger"
                            disabled={disabled()}
                            onClick={remove}
                          >
                            {message("modelSettings.remove")}
                          </ProductButton>
                        </div>
                      </div>
                    </Show>
                    <Show when={current().changesAllowed && props.onAddFolder}>
                      <div class="project-folder-actions">
                        <SharedButton
                          icon={Plus}
                          disabled={busy()}
                          onClick={() => props.onAddFolder?.()}
                        >
                          {message("storagePanel.addModelFolder")}
                        </SharedButton>
                      </div>
                    </Show>
                  </>
                )}
              </Show>
            </ProductPageLoad>
          </div>
        </section>
      }
    >
      <ProductPageLoad
        page={page}
        read={settingsRead()}
        loadingLabel={message("projectFolders.loading")}
      >
        <Show when={state()}>
          {(current) => (
            <form
              class="dinkster-stack model-folder-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (canSubmit()) void add();
              }}
            >
              <SharedField
                label={message("storagePanel.mountFolder")}
                error={
                  error() ||
                  (unreadable() ? message("storagePanel.folderUnreadable") : "")
                }
                description={
                  listed()
                    ? recognised().length > 0
                      ? foundLine()
                      : message("storagePanel.nothingRecognised")
                    : editing()
                      ? undefined
                      : "\u00a0"
                }
              >
                {(attributes) => (
                  <div class="dinkster-actions" data-layout="input">
                    <ProductPathInput
                      {...attributes}
                      value={path()}
                      placeholder={message("storagePanel.noFolderChosen")}
                      disabled={disabled()}
                      onInput={(event) => enterPath(event.currentTarget.value)}
                    />
                    <folderChooser.Control>
                      <SharedButton
                        icon={Folder}
                        disabled={disabled() || !folderChooser.available()}
                        onClick={() => void choose()}
                      >
                        {message("storagePanel.choose")}
                      </SharedButton>
                    </folderChooser.Control>
                  </div>
                )}
              </SharedField>
              <Show when={needsKind()}>
                <SharedField label={message("storagePanel.filesAre")}>
                  {(attributes) => (
                    <SharedSelect
                      {...attributes}
                      value={kind()}
                      placeholder={message("storagePanel.chooseKind")}
                      disabled={disabled()}
                      options={kindOptions()}
                      onChange={setKind}
                    />
                  )}
                </SharedField>
              </Show>
              <Show when={!editing()}>
                <SharedField label={message("storagePanel.mountName")}>
                  {(attributes) => (
                    <SharedInput
                      {...attributes}
                      value={id()}
                      placeholder={message("storagePanel.nameFromFolder")}
                      disabled={disabled()}
                      onInput={(event) => setId(event.currentTarget.value)}
                    />
                  )}
                </SharedField>
              </Show>
              <SharedField label={message("storagePanel.usedBy")}>
                {(attributes) => (
                  <SharedSelect
                    {...attributes}
                    value={visibility()}
                    disabled={disabled()}
                    options={[
                      {
                        value: MODEL_VISIBILITY_ALWAYS_ON,
                        label: message("storagePanel.everyProject"),
                      },
                      {
                        value: MODEL_VISIBILITY_DEFAULT_ON,
                        label: message("modelSettings.default-on"),
                      },
                      {
                        value: MODEL_VISIBILITY_OPT_IN,
                        label: message("modelSettings.opt-in"),
                      },
                    ]}
                    onChange={(value) =>
                      setVisibility(value as ModelLocation["visibility"])
                    }
                  />
                )}
              </SharedField>
              <div class="dinkster-actions" data-layout="switch-end">
                <label for="model-folder-downloads">
                  {message("storagePanel.downloadInto")}
                </label>
                <ProductSwitch
                  id="model-folder-downloads"
                  checked={writable()}
                  label={message("storagePanel.downloadInto")}
                  disabled={disabled()}
                  onChange={setWritable}
                />
              </div>
              <Show when={!current().changesAllowed}>
                <ProductNotice tone="info">
                  {message("projectFolders.disabled")}
                </ProductNotice>
              </Show>
              <Show when={current().changesNeedRestart}>
                <p class="dinkster-description">
                  {message("storagePanel.restartHint")}
                </p>
              </Show>
              <div class="dinkster-dialog-actions">
                <SharedButton
                  icon={editing() ? Save : Plus}
                  type="submit"
                  intent="add"
                  fill="solid"
                  pending={busy()}
                  disabled={!canSubmit() || current().changesAllowed !== true}
                >
                  {message(
                    editing() ? "modelSettings.save" : "storagePanel.addFolder",
                  )}
                </SharedButton>
              </div>
            </form>
          )}
        </Show>
        <folderChooser.Dialog />
      </ProductPageLoad>
    </Show>
  );
}
