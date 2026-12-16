import { LIBRARY_STORAGE_READING_ID } from '@dinkster/core/display-tokens'
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import type {
  DinksterConnection,
  LibraryStorage,
  ModelSettingsState,
} from "@dinkster/client";
import {
  createPageLoad,
  seedStoreValue,
  PageLoadError,
  ProductByteSizeInput,
  ProductConfirmation,
  ProductDialog,
  ProductFieldError,
  ProductInlineProblem,
  ProductPageAnswer,
  ProductPageLoad,
  ProductReservedControl,
  ProductSettingsSection,
  ProductSettingRow,
  ProductSwitch,
  ProductButton,
  useProductStrings,
} from "@dinkster/ui";
import { useAppMessage } from "./locale.js";
import {
  failureMessage,
  failureReason,
  pageLoadFailure,
} from "./request-failure.js";
import { useSignal } from "./solid-adapter.js";
import { dataRead, dataChanged } from "./data-invalidation.js";
import { engineModelSettingsRead, engineRead } from "./engine-reads.js";
import CircleX from "lucide-solid/icons/circle-x";
import Eraser from "lucide-solid/icons/eraser";
import RotateCw from "lucide-solid/icons/rotate-cw";

export function LibraryStorageSettings(props: {
  readonly connection: (Pick<DinksterConnection, "fetchModelSettings" | "principalGeneration"> & { readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "saveSettings">; readonly storageCleanup: Pick<DinksterConnection["api"]["storageCleanup"], "status" | "policy" | "clear"> } });
  readonly onCopyId?: (id: string) => void;
}) {
  const message = useAppMessage();
  const strings = useProductStrings();
  const [modelSettings, setModelSettings] = createSignal<ModelSettingsState>();
  const [readingBusy, setReadingBusy] = createSignal(false);
  const [readingError, setReadingError] = createSignal("");
  let readingGeneration = 0;
  let readingRequest = 0;
  let storageRequest = 0;
  let readingWrites = Promise.resolve();
  let storageWrites = Promise.resolve();
  let storedReading: ModelSettingsState | undefined;
  let storedLimit: number | null = null;
  const principal = createMemo(() =>
    useSignal(props.connection.principalGeneration),
  );
  const load = createMemo(() => {
    principal()();
    const connection = props.connection;
    const readingPage = createPageLoad<ModelSettingsState>();
    const storagePage = createPageLoad<LibraryStorage>();
    let readingRevision = readingRequest;
    let storageRevision = storageRequest;
    const reading = engineModelSettingsRead(connection);
    const storage = engineRead(connection.api.storageCleanup, "status", connection);
    const readReading = dataRead(
      reading.retained.owner,
      "model-settings",
      JSON.parse(reading.retained.key).slice(1),
      async () => {
        const request = readingRequest;
        try {
          const settings = await reading();
          readingRevision = request;
          return settings;
        } catch (cause) {
          throw pageLoadFailure(cause, message("request.settingsLoadFailed"));
        }
      },
      {
        live: false,
        cacheable: () => readingRevision === readingRequest && !readingBusy(),
      },
    );
    const readStorage = dataRead(
      connection,
      "library-storage",
      [principal()()],
      async () => {
        const request = storageRequest;
        try {
          const status = await storage();
          storageRevision = request;
          return status;
        } catch (cause) {
          throw pageLoadFailure(
            cause,
            message("storageSettings.loadFailed"),
            message("request.access.storage"),
          );
        }
      },
      {
        live: false,
        cacheable: () =>
          storageRevision === storageRequest && !busy() && !clearing(),
      },
    );
    return {
      readingPage,
      storagePage,
      readReading,
      readStorage,
      connection,
      readingRevision: () => readingRevision,
      storageRevision: () => storageRevision,
    };
  });
  createEffect(() => {
    const answer = load();
    readingGeneration++;
    readingWrites = Promise.resolve();
    storageWrites = Promise.resolve();
    storedReading = undefined;
    setReadingBusy(false);
    setReadingError("");
    setModelSettings(undefined);
    setStatus(undefined);
    setSaveError(undefined);
    setConfirmClear(false);
    setBusy(false);
    setClearing(false);
    setClearError("");
    onCleanup(() => {
      readingGeneration++;
    });
    dataChanged(answer.connection, ["model-settings"], { notify: false });
    void answer.readingPage.load(answer.readReading);
    void answer.storagePage.load(answer.readStorage);
  });
  createEffect(() => {
    const owner = load();
    const answer = owner.readingPage.value();
    if (
      answer &&
      owner.readingRevision() === readingRequest &&
      !untrack(readingBusy)
    ) {
      storedReading = answer;
      setModelSettings(answer);
    }
  });
  createEffect(() => {
    const owner = load();
    const answer = owner.storagePage.value();
    if (
      answer &&
      owner.storageRevision() === storageRequest &&
      !untrack(busy) &&
      !untrack(clearing)
    ) {
      storedLimit = answer.limitBytes;
      setStatus(answer);
      setLimit(answer.limitBytes);
    }
  });
  const saveReading = async (enabled: boolean): Promise<void> => {
    const state = modelSettings();
    if (
      !state?.changesAllowed ||
      load().readingPage.pending() ||
      load().readingPage.error()
    )
      return;
    const generation = readingGeneration;
    const request = ++readingRequest;
    const active = () => generation === readingGeneration;
    const latest = () => active() && request === readingRequest;
    dataChanged(props.connection, ["model-settings"], { notify: false });
    setReadingBusy(true);
    setReadingError("");
    setModelSettings({
      ...state,
      settings: { ...state.settings, readFoldersWhileRunning: enabled },
    });
    const connection = props.connection;
    readingWrites = readingWrites.then(async () => {
      if (!active()) return;
      const targetKey = engineModelSettingsRead(connection).retained;
      try {
        if (!storedReading?.changesAllowed) {
          setReadingError(message("storageSettings.readingSaveFailed"));
          return;
        }
        const saved = storedReading;
        const next = await connection.api.models.saveSettings(
          { ...saved.settings, readFoldersWhileRunning: enabled },
          saved.revision,
        );
        dataChanged(connection, ["model-settings"], { notify: false });
        seedStoreValue(targetKey, next, { version: next.revision });
        if (active()) storedReading = next;
      } catch {
        if (!active()) return;
        if (latest())
          setReadingError(message("storageSettings.readingSaveFailed"));
        dataChanged(connection, ["model-settings"], { notify: false });
        try {
          const next = await engineModelSettingsRead(connection)();
          if (active()) storedReading = next;
        } catch {
          if (active()) storedReading = { ...state, changesAllowed: false };
        }
      } finally {
        if (latest()) {
          setModelSettings(storedReading);
          readingRequest++;
          setReadingBusy(false);
        }
      }
    });
    await readingWrites;
  };
  const [status, setStatus] = createSignal<LibraryStorage>();
  const [limit, setLimit] = createSignal<number | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [saveError, setSaveError] = createSignal<{
    id: string;
    text: string;
  }>();
  const [clearing, setClearing] = createSignal(false);
  const [confirmClear, setConfirmClear] = createSignal(false);
  const [clearError, setClearError] = createSignal("");
  const canClear = (): boolean =>
    status()?.collectionEnabled === true &&
    status()?.blocked.length === 0 &&
    (status()?.reclaimableBytes ?? 0) > 0;
  const bytes = (value: number | null): string =>
    value === null
      ? message("storageSettings.unknown")
      : message("storageSettings.bytes", { count: value });
  const blockedReason = (reason: string): string =>
    reason === "owner_completeness_unknown"
      ? message("storageSettings.ownerCompletenessUnknown")
      : message("storageSettings.backendBlocked", {
          reason: reason.replaceAll("_", " "),
        });
  let current = true;
  onCleanup(() => {
    current = false;
  });
  const refresh = async (): Promise<void> => {
    if (busy() || load().storagePage.pending()) return;
    await load().storagePage.load(load().readStorage);
  };
  const save = async (next: number | null, id: string): Promise<void> => {
    const previous = status();
    if (!previous?.policyAvailable || (!busy() && next === storedLimit)) return;
    const generation = readingGeneration;
    const request = ++storageRequest;
    const active = () => current && generation === readingGeneration;
    const latest = () => active() && request === storageRequest;
    const connection = props.connection;
    dataChanged(connection, "library-storage");
    setLimit(next);
    setBusy(true);
    setSaveError(undefined);
    storageWrites = storageWrites.then(async () => {
      if (!active()) return;
      try {
        await connection.api.storageCleanup.policy(next);
        if (active()) storedLimit = next;
      } catch (cause) {
        if (latest())
          setSaveError({
            id,
            text: failureReason(cause) ?? message("request.failure"),
          });
      } finally {
        dataChanged(connection, "library-storage");
        if (latest()) {
          setLimit(storedLimit);
          setStatus((value) =>
            value === undefined ? value : { ...value, limitBytes: storedLimit },
          );
          storageRequest++;
          setBusy(false);
          await refresh();
        }
      }
    });
    await storageWrites;
  };
  const clear = async (): Promise<void> => {
    if (busy() || load().storagePage.pending() || !canClear()) return;
    const generation = readingGeneration;
    const active = () => current && generation === readingGeneration;
    setBusy(true);
    setClearing(true);
    setClearError("");
    let refreshAfterClear = false;
    const connection = props.connection;
    dataChanged(connection, "library-storage");
    try {
      const next = await connection.api.storageCleanup.clear();
      if (!active()) return;
      refreshAfterClear = next.collectionEnabled && next.blocked.length === 0;
      setStatus((previous) =>
        previous === undefined
          ? undefined
          : {
              ...previous,
              collectionEnabled: next.collectionEnabled,
              blocked: next.blocked,
              reclaimableBytes: null,
            },
      );
    } catch (cause) {
      if (active()) setClearError(failureMessage(cause));
    } finally {
      dataChanged(connection, "library-storage");
      if (active()) {
        setConfirmClear(false);
        setClearing(false);
        setBusy(false);
      }
    }
    if (active() && refreshAfterClear) await refresh();
  };
  const byteFields = [
    "temporaryBytes",
    "adoptedBytes",
    "reclaimableBytes",
  ] as const;
  return (
    <section class="dinkster-stack" data-testid="library-storage-settings">
      <ProductSettingsSection title={message("storageSettings.folderReading")}>
        <ProductSettingRow
          id="library-storage-reading"
          controlKind="switch"
          label={message("storageSettings.readFoldersWhileRunning")}
          description={message("storageSettings.readingDescription")}
          error={readingError() || undefined}
          modified={false}
          resetLabel=""
          menuLabel={message("settingsPage.actions", {
            name: message("storageSettings.readFoldersWhileRunning"),
          })}
          copyIdLabel={message("runtimeSettings.page.copyId")}
          onReset={() => {}}
          onCopyId={() => props.onCopyId?.(LIBRARY_STORAGE_READING_ID)}
          menuItems={
            props.onCopyId
              ? [
                  {
                    label: message("runtimeSettings.page.copyId"),
                    description: LIBRARY_STORAGE_READING_ID,
                    copy: true,
                    onSelect: () => props.onCopyId?.(LIBRARY_STORAGE_READING_ID),
                  },
                ]
              : []
          }
        >
          <ProductReservedControl
            visible={false}
            fallback={
              <ProductPageAnswer
                page={load().readingPage}
                arrival="none"
                fallback={
                  <Show when={!load().readingPage.error()}>
                    <span class="dinkster-setting-locked" role="status">
                      {strings.loading}
                    </span>
                  </Show>
                }
              >
                {() => (
                  <>
                    <Show
                      when={modelSettings()?.changesAllowed}
                      fallback={
                        <output
                          id="library-storage-reading"
                          class="dinkster-setting-locked"
                        >
                          {message(
                            modelSettings()?.settings.readFoldersWhileRunning
                              ? "runtimeSettings.page.on"
                              : "runtimeSettings.page.off",
                          )}
                        </output>
                      }
                    >
                      <ProductSwitch
                        id="library-storage-reading"
                        label={message(
                          "storageSettings.readFoldersWhileRunning",
                        )}
                        aria-describedby={`library-storage-reading-description${readingError() ? " library-storage-reading-error" : ""}`}
                        disabled={
                          load().readingPage.pending() ||
                          !!load().readingPage.error()
                        }
                        checked={
                          modelSettings()?.settings.readFoldersWhileRunning ===
                          true
                        }
                        onChange={(enabled) => {
                          void saveReading(enabled);
                        }}
                      />
                    </Show>
                  </>
                )}
              </ProductPageAnswer>
            }
          >
            <span class="dinkster-setting-locked">{strings.loading}</span>
          </ProductReservedControl>
        </ProductSettingRow>
        <p class="dinkster-settings-note">
          <ProductReservedControl
            visible={
              modelSettings()?.changesAllowed === false &&
              !load().readingPage.error()
            }
            fallback={
              <Show when={load().readingPage.error()}>
                {(error) => (
                  <ProductInlineProblem
                    message={message("storageSettings.readingLoadFailed")}
                    retryPresentation="text"
                    onRetry={
                      !(error() instanceof PageLoadError) ||
                      (error() as PageLoadError).retryable
                        ? () => {
                            void load().readingPage.load(load().readReading);
                          }
                        : undefined
                    }
                    retryPending={load().readingPage.pending()}
                  />
                )}
              </Show>
            }
          >
            {message("runtimeSettings.page.locked")}
          </ProductReservedControl>
        </p>
      </ProductSettingsSection>
      <ProductPageLoad
        page={load().storagePage}
        read={load().readStorage}
        loadingLabel={message("storageSettings.loading")}
      >
        <div class="dinkster-stack">
          <Show when={status()}>
            {(loaded) => (
              <>
                <ProductSettingsSection
                  title={message("storageSettings.title")}
                >
                  <dl class="dinkster-settings-facts">
                    <For each={byteFields}>
                      {(field) => (
                        <div>
                          <dt>{message(`storageSettings.${field}`)}</dt>
                          <dd>
                            <Show
                              when={
                                field !== "reclaimableBytes" ||
                                loaded()[field] !== null
                              }
                            >
                              <output id={`library-storage-${field}`}>
                                {bytes(loaded()[field])}
                              </output>
                            </Show>
                            <Show
                              when={
                                field === "reclaimableBytes" &&
                                canClear() &&
                                !busy() &&
                                !load().storagePage.pending()
                              }
                            >
                              <ProductButton
                                density="panel"
                                icon={Eraser}
                                onClick={() => setConfirmClear(true)}
                              >
                                {message("storageSettings.clear")}
                              </ProductButton>
                            </Show>
                          </dd>
                        </div>
                      )}
                    </For>
                  </dl>
                  <For each={loaded().blocked}>
                    {(reason) => (
                      <p class="dinkster-settings-note">
                        {blockedReason(reason)}
                      </p>
                    )}
                  </For>
                  <Show when={clearError()}>
                    {(reason) => (
                      <ProductFieldError>{reason()}</ProductFieldError>
                    )}
                  </Show>
                </ProductSettingsSection>
                <ProductSettingsSection
                  title={message("storageSettings.limitSection")}
                >
                  <For
                    each={[
                      "library-storage-limited",
                      ...(limit() !== null && loaded().policyAvailable
                        ? ["library-storage-limit"]
                        : []),
                    ]}
                  >
                    {(id) => {
                      const label = () =>
                        message(
                          id === "library-storage-limited"
                            ? "storageSettings.limited"
                            : "storageSettings.limit",
                        );
                      return (
                        <ProductSettingRow
                          id={id}
                          label={label()}
                          modified={false}
                          resetLabel=""
                          error={
                            id === "library-storage-limited" &&
                            saveError()?.id === id
                              ? saveError()?.text
                              : undefined
                          }
                          menuLabel={message("settingsPage.actions", {
                            name: label(),
                          })}
                          copyIdLabel={message("runtimeSettings.page.copyId")}
                          onReset={() => {}}
                          onCopyId={() => props.onCopyId?.(id)}
                          menuItems={
                            props.onCopyId
                              ? [
                                  {
                                    label: message(
                                      "runtimeSettings.page.copyId",
                                    ),
                                    description: id,
                                    copy: true,
                                    onSelect: () => props.onCopyId?.(id),
                                  },
                                ]
                              : []
                          }
                        >
                          <Show when={loaded().policyAvailable}>
                            <Show
                              when={id === "library-storage-limited"}
                              fallback={
                                <ProductByteSizeInput
                                  id={id}
                                  aria-label={label()}
                                  value={limit()!}
                                  minimum={1}
                                  error={
                                    saveError()?.id === id
                                      ? saveError()?.text
                                      : undefined
                                  }
                                  onCommit={(next) => {
                                    void save(next, id);
                                  }}
                                />
                              }
                            >
                              <ProductSwitch
                                id={id}
                                label={label()}
                                checked={limit() !== null}
                                aria-describedby={
                                  saveError()?.id === id
                                    ? `${id}-error`
                                    : undefined
                                }
                                onChange={(limited) => {
                                  void save(limited ? 21474836480 : null, id);
                                }}
                              />
                            </Show>
                          </Show>
                        </ProductSettingRow>
                      );
                    }}
                  </For>
                  <Show
                    when={
                      limit() !== null &&
                      loaded().temporaryBytes !== null &&
                      loaded().temporaryBytes! > limit()!
                    }
                  >
                    <p class="dinkster-settings-note">
                      {message("storageSettings.overLimit")}
                    </p>
                  </Show>
                  <Show when={!loaded().policyAvailable}>
                    <p class="dinkster-settings-note" role="status">
                      {message("storageSettings.policyUnavailable")}
                    </p>
                  </Show>
                </ProductSettingsSection>
              </>
            )}
          </Show>
          <Show when={status() && !status()?.policyAvailable}>
            <ProductButton
              density="panel"
              icon={RotateCw}
              onClick={() => {
                void refresh();
              }}
            >
              {message("storageSettings.refresh")}
            </ProductButton>
          </Show>
          <Show when={confirmClear()}>
            <ProductDialog
              title={message("storageSettings.confirmTitle")}
              onDismiss={() => setConfirmClear(false)}
            >
              <ProductConfirmation
                consequence={message("storageSettings.confirmDescription", {
                  size: bytes(status()?.reclaimableBytes ?? null),
                })}
                actionIcon={CircleX}
                actionLabel={message("storageSettings.clear")}
                intent="remove"
                pending={clearing()}
                pendingMessage={message("storageSettings.clearing")}
                onCancel={() => setConfirmClear(false)}
                onConfirm={() => {
                  void clear();
                }}
              />
            </ProductDialog>
          </Show>
        </div>
      </ProductPageLoad>
    </section>
  );
}
