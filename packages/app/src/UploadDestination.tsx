import {
  createEffect,
  createMemo,
  createUniqueId,
  onCleanup,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import type {
  DinksterConnection,
  MountLocations,
  MountSettings,
} from "@dinkster/client";
import {
  createPageLoad,
  PageLoadError,
  ProductCheckbox as SharedCheckbox,
  ProductField as SharedField,
  ProductInlineProblem,
  ProductPanel,
  ProductPath,
  ProductButton,
  ProductSwitch,
  ProductTextInput as SharedTextInput,
} from "@dinkster/ui";
import { ProductTextInput } from "./ProductControls.js";
import { ProductField, ProductNotice } from "./ProductForm.js";
import { ProductSelect } from "./ProductSelect.js";
import { useAppMessage } from "./locale.js";
import type { UploadDestinationChoice } from "./upload-destination.js";
import { pageLoadFailure } from "./request-failure.js";
import Pencil from "lucide-solid/icons/pencil";
import { useSignal } from "./solid-adapter.js";
import {
  engineMountLocationsRead,
  engineMountSettingsRead,
} from "./engine-reads.js";

export function UploadDestination(props: {
  readonly connection: Pick<
    DinksterConnection,
    | "fetchMountSettings"
    | "fetchMountLocations"
    | "onMountsChanged"
    | "principalGeneration"
  >;
  readonly machine: string;
  readonly multipleMachines?: boolean;
  readonly value: UploadDestinationChoice;
  readonly disabled?: boolean;
  readonly onChange: (value: UploadDestinationChoice) => void;
  readonly onAvailabilityChange?: (available: boolean) => void;
  readonly picker?: {
    readonly expanded: boolean;
    readonly onToggle: () => void;
    readonly footer: (
      summary: () => JSX.Element,
      validFolder: () => boolean,
      available: () => boolean,
      canUpload: () => boolean,
    ) => JSX.Element;
  };
}) {
  const message = useAppMessage();
  const id = createUniqueId();
  const page = createPageLoad<MountSettings>();
  const paths = createPageLoad<MountLocations>();
  const settings = () => page.value();
  const locations = () => paths.value();
  const principal = createMemo(() =>
    useSignal(props.connection.principalGeneration),
  );
  const read = createMemo(() => {
    const connection = props.connection;
    principal()();
    const baseSettings = engineMountSettingsRead(connection);
    const baseLocations = engineMountLocationsRead(connection);
    return {
      settings: Object.assign(
        async () => {
          try {
            return await baseSettings();
          } catch (cause) {
            throw pageLoadFailure(cause, message("folders.choiceFailed"));
          }
        },
        { retained: baseSettings.retained, versioned: true as const },
      ),
      locations: Object.assign(
        async () => {
          try {
            return await baseLocations();
          } catch (cause) {
            throw pageLoadFailure(cause, message("folders.choiceFailed"));
          }
        },
        { retained: baseLocations.retained, versioned: true as const },
      ),
    };
  });
  createEffect(() => {
    const request = read();
    untrack(() => {
      void page.load(request.settings);
      void paths.load(request.locations);
    });
  });
  const writable = () => {
    const known =
      settings()?.mounts.filter(
        (mount) =>
          mount.mode === "readwrite" &&
          mount.state === "ready" &&
          !mount.saveError,
      ) ?? [];
    return locations() === undefined
      ? known
      : (locations()?.activeMounts?.filter(
          (mount) =>
            mount.mode === "readwrite" &&
            mount.state === "ready" &&
            !mount.saveError &&
            known.some((configured) => configured.id === mount.id),
        ) ?? []);
  };
  const selected = () =>
    writable().find(
      (mount) =>
        mount.id ===
        (props.value.mount || (locations() ?? settings())?.importMount),
    );
  const unavailable = () =>
    settings() !== undefined &&
    locations() !== undefined &&
    Boolean(props.value.mount) &&
    selected() === undefined;
  const folderError = () => {
    const folder = props.value.folder ?? "";
    return folder !== "" &&
      (folder.includes("\\") ||
        folder
          .split("/")
          .some((part) => part === "" || part === "." || part === ".."))
      ? message("uploadDestination.folderError")
      : undefined;
  };
  const available = () =>
    !page.pending() &&
    !page.error() &&
    settings() !== undefined &&
    !paths.pending() &&
    !paths.error() &&
    locations() !== undefined;
  const retry = () => {
    void page.load(read().settings);
    void paths.load(read().locations);
  };
  createEffect(() => props.onAvailabilityChange?.(available()));
  onCleanup(() => props.onAvailabilityChange?.(false));
  const mountProblem = () => {
    const failure = page.error() ?? paths.error();
    if (!failure) return undefined;
    const retryable = !(failure instanceof PageLoadError) || failure.retryable;
    return (
      <ProductInlineProblem
        message={failure.message}
        retryPending={page.pending() || paths.pending()}
        onRetry={retryable ? retry : undefined}
      />
    );
  };
  return (
    <div
      class="upload-destination-load"
      data-picker={props.picker ? "" : undefined}
    >
      <Show
        when={props.picker}
        keyed
        fallback={
          <section
            class="runtime-settings-body upload-destination"
            data-testid="upload-destination"
          >
            <ProductField
              controlId={`${id}-mount`}
              label={message("uploadDestination.folder")}
              layout="stack"
              description={
                props.multipleMachines
                  ? message("uploadDestination.machine", {
                      machine: props.machine,
                    })
                  : undefined
              }
            >
              <div class="dinkster-path-choice">
                <Show when={!page.error()} fallback={mountProblem()}>
                  <Show
                    when={page.value() !== undefined}
                    fallback={
                      <span class="dinkster-description">
                        {message("uploadDestination.checking")}
                      </span>
                    }
                  >
                    <ProductSelect
                      id={`${id}-mount`}
                      testId="upload-destination-mount"
                      selectedId={props.value.mount ?? ""}
                      ariaLabel={message("uploadDestination.folder")}
                      disabled={props.disabled === true}
                      options={[
                        {
                          id: "",
                          value: "",
                          label: message("uploadDestination.default"),
                        },
                        ...writable().map((mount) => ({
                          id: mount.id,
                          value: mount.id,
                          label: mount.id,
                          ...(mount.path ? { path: mount.path } : {}),
                        })),
                        ...(unavailable()
                          ? [
                              {
                                id: props.value.mount!,
                                value: props.value.mount!,
                                label: message("uploadDestination.missing", {
                                  mount: props.value.mount!,
                                }),
                                disabled: true,
                              },
                            ]
                          : []),
                      ]}
                      onSelect={(option) =>
                        props.onChange({
                          ...props.value,
                          mount: option.value,
                          folder: "",
                        })
                      }
                    />
                    <Show when={selected()?.path}>
                      {(path) => <ProductPath plain value={path()} />}
                    </Show>
                  </Show>
                </Show>
              </div>
            </ProductField>
            <ProductField
              controlId={`${id}-folder`}
              label={message("uploadDestination.subfolder")}
              layout="stack"
            >
              <ProductTextInput
                id={`${id}-folder`}
                data-testid="upload-destination-folder"
                value={props.value.folder ?? ""}
                disabled={props.disabled}
                onInput={(event) =>
                  props.onChange({
                    ...props.value,
                    folder: event.currentTarget.value,
                  })
                }
              />
            </ProductField>
            <ProductField
              controlId={`${id}-remember`}
              label={message("uploadDestination.remember")}
              layout="row"
            >
              <ProductSwitch
                id={`${id}-remember`}
                testId="upload-destination-remember"
                checked={props.value.remember}
                disabled={props.disabled === true}
                label={message("uploadDestination.remember")}
                onChange={(remember) =>
                  props.onChange({ ...props.value, remember })
                }
              />
            </ProductField>
            <Show
              when={
                !page.error() &&
                locations() &&
                !props.value.mount &&
                !selected()
              }
            >
              <ProductNotice tone="warning">
                {message("uploadDestination.defaultUnavailable")}
              </ProductNotice>
            </Show>
            <Show when={!page.error() && settings()?.restartRequired}>
              <ProductNotice tone="warning">
                {message("uploadDestination.restart")}
              </ProductNotice>
            </Show>
            <Show when={!page.error() && unavailable()}>
              <ProductNotice tone="error">
                {message("uploadDestination.missing", {
                  mount: props.value.mount!,
                })}
              </ProductNotice>
            </Show>
          </section>
        }
      >
        {(picker) => (
          <>
            <Show when={picker.expanded}>
              <div
                class="asset-destination-settings"
                data-testid="upload-destination"
              >
                <ProductPanel fill="quiet">
                  <SharedField
                    label={message("uploadDestination.mountLabel")}
                    layout="inline"
                  >
                    {(attributes) => (
                      <div class="dinkster-path-choice">
                        <Show when={!page.error()} fallback={mountProblem()}>
                          <Show
                            when={page.value() !== undefined}
                            fallback={
                              <span class="dinkster-description">
                                {message("uploadDestination.checking")}
                              </span>
                            }
                          >
                            <ProductSelect
                              id={attributes.id}
                              ariaDescribedBy={attributes["aria-describedby"]}
                              ariaLabel={message(
                                "uploadDestination.mountLabel",
                              )}
                              testId="upload-destination-mount"
                              selectedId={selected()?.id ?? ""}
                              disabled={props.disabled === true}
                              options={writable().map((mount) => ({
                                id: mount.id,
                                value: mount.id,
                                label: mount.id,
                                ...(mount.path ? { path: mount.path } : {}),
                              }))}
                              onSelect={(option) =>
                                props.onChange({
                                  ...props.value,
                                  mount: option.value,
                                  folder: "",
                                })
                              }
                            />
                            <Show when={selected()?.path}>
                              {(path) => <ProductPath plain value={path()} />}
                            </Show>
                          </Show>
                        </Show>
                      </div>
                    )}
                  </SharedField>
                  <SharedField
                    label={message("uploadDestination.folderLabel")}
                    layout="inline"
                    {...(folderError() ? { error: folderError()! } : {})}
                  >
                    {(attributes) => (
                      <SharedTextInput
                        {...attributes}
                        data-testid="upload-destination-folder"
                        value={props.value.folder ?? ""}
                        disabled={props.disabled === true}
                        onInput={(event) =>
                          props.onChange({
                            ...props.value,
                            folder: event.currentTarget.value,
                          })
                        }
                      />
                    )}
                  </SharedField>
                  <SharedField layout="self-labeled">
                    {(attributes) => (
                      <SharedCheckbox
                        {...attributes}
                        data-testid="upload-destination-remember"
                        label={message("uploadDestination.remember")}
                        checked={props.value.remember}
                        disabled={props.disabled === true}
                        onChange={(event) =>
                          props.onChange({
                            ...props.value,
                            remember: event.currentTarget.checked,
                          })
                        }
                      />
                    )}
                  </SharedField>
                </ProductPanel>
              </div>
            </Show>
            {picker.footer(
              () => (
                <span
                  class="asset-destination-summary"
                  data-testid="upload-destination-summary"
                  data-unavailable={
                    page.value() !== undefined && selected() === undefined
                  }
                >
                  <Show when={!page.error()} fallback={mountProblem()}>
                    <Show
                      when={page.value() !== undefined}
                      fallback={
                        <span class="dinkster-description">
                          {message("uploadDestination.checking")}
                        </span>
                      }
                    >
                      <Show
                        when={selected()}
                        fallback={
                          <span>
                            {message(
                              props.value.mount
                                ? "uploadDestination.missing"
                                : "uploadDestination.defaultUnavailable",
                              { mount: props.value.mount ?? "" },
                            )}
                          </span>
                        }
                      >
                        {(mount) => (
                          <span>
                            {message("uploadDestination.copiedTo", {
                              path: `${mount().id}/${props.value.folder ? `${props.value.folder}/` : ""}`,
                            })}
                          </span>
                        )}
                      </Show>{" "}
                      <ProductButton
                        density="panel"
                        icon={Pencil}
                        aria-expanded={picker.expanded}
                        disabled={props.disabled === true}
                        onClick={picker.onToggle}
                      >
                        {message("uploadDestination.change")}
                      </ProductButton>
                    </Show>
                  </Show>
                </span>
              ),
              () => folderError() === undefined,
              available,
              () => available() && selected() !== undefined,
            )}
          </>
        )}
      </Show>
      <Show when={!page.error() && paths.error()}>{mountProblem()}</Show>
    </div>
  );
}
