import {
  createEffect,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import {
  buildGraphConnectivity,
  defaultValuesOf,
  effectiveWidgetDefault,
  elaborateInterface,
  elabInputsOf,
  valueKeyOf,
  type CommandInvocation,
  type CommandOutcome,
  type Json,
  type JsonObject,
} from "@dinkster/core";
import { isCurveValue } from "@dinkster/widgets";
import type { PreviewData } from "@dinkster/client";
import {
  CanvasEditorSpace,
  ProductDialog,
  ProductSecretDialog,
} from "@dinkster/ui";
import {
  firstOccurrencePaths,
  viewInstancePath,
  type AppState,
  type Backend,
  type Tab,
} from "./app-state.js";
import {
  appViewWidgetPresentation,
  parameterValueCommand,
  type ParamRow,
} from "./app-view-rows.js";
import { AppWidgetPreview } from "./AppWidgetPreview.js";
import {
  AudioRecordController,
  AudioRecordSpace,
  CAMERA_ANGLE_PARTS,
  CameraAngleSpace,
  CurveSpace,
  SaveTargetSpace,
  WebcamSpace,
  latestCurveHistogram,
} from "./InNodeEditorSpaces.js";
import { Load3dSpace } from "./InNodeLoad3dSpace.js";
import { openLoad3dSource } from "./load3d-source.js";
import { ProductButton } from "./ProductControls.js";
import { WidgetEditor, type WidgetEditorState } from "./WidgetEditor.js";
import { withMaterializeFrames } from "./widget-editor-command.js";
import { useSignal } from "./solid-adapter.js";
import { useAppMessage } from "./locale.js";
import { HostUiProviderHost } from "./host-ui.js";
import { ImageCompareSpace } from "./InNodeImageCompareSpace.js";
import {
  imageCompareFrames,
  IMAGE_COMPARE_SIDES,
  readImageCompareInput,
  type ImageCompareSide,
} from "./image-compare-frames.js";
import { savePlacesRead } from "./storage-places.js";
import { secretNamesRead } from "./secret-names.js";

export const exposedInlineEditor = (kind: string | undefined): boolean =>
  kind === "AUDIO_RECORD" ||
  kind === "WEBCAM" ||
  kind === "IMAGECOMPARE" ||
  kind === "BUTTON";

export const exposedEditorField = (kind: string | undefined): boolean =>
  kind === "SECRET" ||
  kind === "PAINTER" ||
  kind === "BOUNDING_BOX" ||
  kind === "MOUNT" ||
  exposedEditorSpace(kind) ||
  exposedInlineEditor(kind);

const exposedEditorSpace = (kind: string | undefined): boolean =>
  kind === "CURVE" ||
  kind === "CAMERA_ANGLE_VIEW" ||
  kind === "LOAD_3D" ||
  kind === "SAVE_TARGET";

export interface ExposedWidgetEditorSession {
  readonly tab: Tab;
  readonly current: () => boolean;
  readonly dispatchEdit?: (
    invocation: CommandInvocation,
  ) => CommandOutcome | Promise<CommandOutcome>;
}

export function ExposedWidgetEditorField(props: {
  readonly app: AppState;
  readonly backend: Backend;
  readonly row: Extract<ParamRow, { kind: "live" }>;
  readonly labelId: string;
  readonly disabled?: boolean;
  readonly open: () => ExposedWidgetEditorSession;
}) {
  const message = useAppMessage();
  let button!: HTMLButtonElement;
  let layer!: HTMLDivElement;
  let live = true;
  let clickAway: (() => unknown) | undefined;
  const tick = useSignal(props.app.backendsTick);
  const [secretRevision, setSecretRevision] = createSignal(0);
  const [secretFacts, setSecretFacts] = createSignal<Record<string, Json>>({});
  const buttonProblemOwner = Symbol("exposed-button");
  const [opened, setOpened] = createSignal<
    ReturnType<typeof props.open> & { readonly ed: WidgetEditorState }
  >();
  onCleanup(() => {
    live = false;
  });
  createEffect(() => {
    secretRevision();
    const backend = props.backend;
    const generation = backend.connection.principalGeneration.get();
    const name = props.row.value;
    const request = new AbortController();
    setSecretFacts({});
    onCleanup(() => request.abort());
    if (
      props.row.item.spec.secret !== true ||
      typeof name !== "string" ||
      name === ""
    )
      return;
    void backend.connection.api.identity
      .secret(name, request.signal)
      .then((presence) => {
        if (
          !request.signal.aborted &&
          backend.connection.principalGeneration.get() === generation
        )
          setSecretFacts({ [name]: presence.set });
      })
      .catch(() => undefined);
  });
  const close = () => {
    setOpened(undefined);
    queueMicrotask(() => {
      if (live && button?.isConnected) button.focus();
    });
  };
  createEffect(() => {
    const unsubscribe = props.backend.connection.principalGeneration.subscribe(
      () => {
        close();
        setSecretRevision((revision) => revision + 1);
      },
    );
    onCleanup(unsubscribe);
    onCleanup(
      props.backend.connection.secretRevision.subscribe(() =>
        setSecretRevision((revision) => revision + 1),
      ),
    );
  });
  createEffect(() => {
    tick();
    const owner = opened();
    if (owner === undefined) return;
    if (!owner.current()) {
      close();
      return;
    }
    if (props.row.item.spec.secret === true) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        clickAway?.();
      }
    };
    const outside = (event: PointerEvent) => {
      if (
        !layer.contains(event.target as Node) &&
        !button.contains(event.target as Node)
      )
        clickAway?.();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside, true);
    });
  });
  return (
    <Switch
      fallback={
        <>
          <ProductButton
            ref={button}
            class="app-view-widget-action"
            type="button"
            aria-label={message("choiceList.editLabel", {
              label: props.row.label,
            })}
            aria-describedby={props.labelId}
            aria-description={
              props.row.item.spec.secret === true
                ? message(
                    secretFacts()[
                      typeof props.row.value === "string" ? props.row.value : ""
                    ] === true
                      ? "secretWidget.set"
                      : "secretWidget.notSet",
                  )
                : undefined
            }
            disabled={props.disabled}
            aria-haspopup="dialog"
            aria-expanded={opened() !== undefined}
            data-testid="exposed-widget-editor"
            onClick={() => {
              if (props.disabled) return;
              if (opened()) {
                clickAway?.();
                return;
              }
              const owner = props.open();
              if (!owner.current()) return;
              const row = props.row;
              clickAway = exposedEditorSpace(row.spec?.widgetType)
                ? close
                : undefined;
              const rect = button.getBoundingClientRect();
              const viewId = appViewWidgetPresentation(
                row,
                props.app.widgetRegistry,
              )?.view.id;
              setOpened({
                ...owner,
                ed: {
                  tab: owner.tab,
                  graphId: row.entry.graphId,
                  instancePath:
                    firstOccurrencePaths(owner.tab.store.doc).get(
                      row.entry.graphId,
                    ) ?? [],
                  label: row.label,
                  target: {
                    kind: "input",
                    nodeId: row.entry.nodeId,
                    valueKey: row.valueKey,
                    ...(row.item.parts === undefined
                      ? {}
                      : { parts: row.item.parts }),
                    ...(row.item.materialize === undefined
                      ? {}
                      : { materialize: row.item.materialize }),
                  },
                  spec: row.spec,
                  declaredType: row.item.spec.type,
                  initial: row.value,
                  multiline: false,
                  ...(viewId === undefined ? {} : { viewId }),
                  ...(viewId === "core.mount"
                    ? {
                        inRow: {
                          look: "original" as const,
                          nodeTop: rect.top,
                          nodeBottom: rect.bottom,
                          storedAtOpen: row.value ?? null,
                        },
                      }
                    : {}),
                  rect: {
                    x: rect.left,
                    y: rect.top,
                    width: rect.width,
                    height: rect.height,
                  },
                },
              });
            }}
          >
            <AppWidgetPreview
              row={props.row}
              registry={props.app.widgetRegistry}
              facts={{ SECRET: secretFacts() }}
            />
          </ProductButton>
          <Show when={opened()} keyed>
            {(owner) => (
              <Portal>
                <div
                  ref={layer}
                  class={
                    exposedEditorSpace(owner.ed.spec?.widgetType) ||
                    props.row.item.spec.secret === true
                      ? "dinkster-root"
                      : "dinkster-root palette-layer widget-popover-layer"
                  }
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onDblClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  <Show
                    when={props.row.item.spec.secret === true}
                    fallback={
                      <Show
                        when={exposedEditorSpace(owner.ed.spec?.widgetType)}
                        fallback={
                          <WidgetEditor
                            app={props.app}
                            ed={owner.ed}
                            viewport={() => ({ x: 0, y: 0, scale: 1 })}
                            dispatchEdit={(invocation) => {
                              if (!live || !owner.current())
                                return { ok: false, diagnostics: [] };
                              return (
                                owner.dispatchEdit?.(invocation) ??
                                props.app.dispatchEditTo(owner.tab, invocation)
                              );
                            }}
                            bindClickAway={(handler) => {
                              clickAway = handler;
                            }}
                            onClose={close}
                          />
                        }
                      >
                        <ExposedEditorSpace
                          app={props.app}
                          row={props.row}
                          owner={owner}
                          close={close}
                        />
                      </Show>
                    }
                  >
                    <ExposedSecretEditor
                      app={props.app}
                      row={props.row}
                      owner={owner}
                      close={close}
                      onSaved={() => {
                        close();
                        setSecretRevision((revision) => revision + 1);
                      }}
                    />
                  </Show>
                </div>
              </Portal>
            )}
          </Show>
        </>
      }
    >
      <Match
        when={
          appViewWidgetPresentation(props.row, props.app.widgetRegistry)?.view
            .id === "core.button"
        }
      >
        <div onDblClick={(event) => event.stopPropagation()}>
          <HostUiProviderHost
            owner={buttonProblemOwner}
            provider={
              appViewWidgetPresentation(props.row, props.app.widgetRegistry)!
                .view.editorUi!
            }
            surface="widget-editor"
            commands={props.app.commands}
            replaceProblems={(owner, diagnostics) =>
              props.app.replaceProblems(owner, diagnostics)
            }
            data={{
              value: props.row.value ?? null,
              widget: {
                type: "BUTTON",
                options: {
                  ...props.row.spec!.options,
                  disabled:
                    props.disabled === true ||
                    props.row.spec!.options["disabled"] === true,
                },
              },
              target: {
                kind: "input",
                graphId: props.row.entry.graphId,
                nodeId: props.row.entry.nodeId,
                inputId: props.row.valueKey,
              },
            }}
          />
        </div>
      </Match>
      <Match
        when={
          appViewWidgetPresentation(props.row, props.app.widgetRegistry)?.view
            .id === "core.imageCompare"
        }
      >
        <Show when={props.row} keyed>
          {(row) => (
            <ExposedImageCompare
              app={props.app}
              row={row}
              tab={untrack(props.open).tab}
            />
          )}
        </Show>
      </Match>
      <Match when={exposedInlineEditor(props.row.spec?.widgetType)}>
        <ExposedCaptureField {...props} />
      </Match>
    </Switch>
  );
}

function ExposedImageCompare(props: {
  readonly app: AppState;
  readonly row: Extract<ParamRow, { kind: "live" }>;
  readonly tab: Tab;
}) {
  const document = useSignal(props.tab.store.document);
  // An exposed field names a definition's node and shows its first occurrence.
  const place = () => ({
    ...props.row.entry,
    instancePath: firstOccurrencePaths(document()).get(props.row.entry.graphId) ?? [],
  });
  const executions = useSignal(props.app.store.executions);
  const tick = useSignal(props.app.backendsTick);
  const backend = props.app.backendForTab(props.tab);
  const principal = useSignal(backend.connection.principalGeneration);
  const [arriving, setArriving] = createSignal<
    Readonly<Record<ImageCompareSide, readonly PreviewData[]>>
  >({ image_a: [], image_b: [] });
  createEffect(() => {
    document();
    executions();
    tick();
    principal();
    setArriving({ image_a: [], image_b: [] });
    if (props.row.spec?.options["fromInputs"] !== true) return;
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    for (const side of IMAGE_COMPARE_SIDES) {
      const inputId =
        props.row.item.parts?.reads[side] ?? props.row.item.parts?.writes[side];
      if (inputId === undefined) continue;
      void readImageCompareInput(
        props.app,
        props.tab,
        { ...place(), inputId },
        abort.signal,
      )
        .then((frames) => {
          if (!abort.signal.aborted)
            setArriving((previous) => ({ ...previous, [side]: frames }));
        })
        .catch(() => undefined);
    }
  });
  const frames = () => {
    document();
    executions();
    tick();
    principal();
    const streamed = imageCompareFrames(props.app, props.tab, {
      ...place(),
      parts: props.row.item.parts,
    });
    return {
      image_a: streamed.image_a.length ? streamed.image_a : arriving().image_a,
      image_b: streamed.image_b.length ? streamed.image_b : arriving().image_b,
    };
  };
  return (
    <div
      onPointerDown={(event) => event.stopPropagation()}
      onDblClick={(event) => event.stopPropagation()}
    >
      <CanvasEditorSpace>
        <ImageCompareSpace frames={frames()} />
      </CanvasEditorSpace>
    </div>
  );
}

function ExposedCaptureField(props: {
  readonly app: AppState;
  readonly backend: Backend;
  readonly row: Extract<ParamRow, { kind: "live" }>;
  readonly disabled?: boolean;
  readonly open: () => ExposedWidgetEditorSession;
}) {
  const tick = useSignal(props.app.backendsTick);
  const principal = () => props.backend.connection.principalGeneration;
  const [revision, setRevision] = createSignal(0);
  createEffect(() => {
    onCleanup(principal().subscribe(() => setRevision((value) => value + 1)));
  });
  const [owner, setOwner] = createSignal(untrack(props.open));
  let live = true;
  let refreshing = false;
  onCleanup(() => {
    live = false;
  });
  createEffect(() => {
    tick();
    revision();
    props.row;
    if (!owner().current() && !props.disabled && !refreshing) {
      refreshing = true;
      // The host finishes its private-document updates before a replacement binds them.
      queueMicrotask(() => {
        refreshing = false;
        if (live && !props.disabled && !owner().current())
          setOwner(untrack(props.open));
      });
    }
  });
  return (
    <Show when={owner()} keyed>
      {(session) => {
        const native =
          props.backend.protocol === "dinkster"
            ? props.backend.connection
            : undefined;
        const current = () => !props.disabled && session.current();
        const commit = (value: Json) => {
          if (!current()) return;
          const invocation = parameterValueCommand(props.row, value);
          void (
            session.dispatchEdit?.(invocation) ??
            props.app.dispatchEditTo(session.tab, invocation)
          );
        };
        const recorder = new AudioRecordController({
          upload:
            native === undefined
              ? undefined
              : (file, signal) =>
                  native.uploadMediaAsset(file, {
                    scope: "local",
                    kind: "media/audio",
                    name: file.name,
                    signal,
                  }),
          fetchBytes:
            native === undefined
              ? undefined
              : (clip, signal) => native.fetchAssetBytes(clip.digest, signal),
          commit,
        });
        onCleanup(() => recorder.dispose());
        const dimension = (part: string) => {
          const key =
            props.row.item.parts?.writes[part] ??
            props.row.item.parts?.reads[part];
          const value =
            key === undefined
              ? undefined
              : session.tab.store.doc.graphs[props.row.entry.graphId]?.nodes[
                  props.row.entry.nodeId
                ]?.values[key];
          return typeof value === "number" ? value : 0;
        };
        return (
          <div onDblClick={(event) => event.stopPropagation()}>
            <CanvasEditorSpace>
              <Switch>
                <Match
                  when={
                    appViewWidgetPresentation(
                      props.row,
                      props.app.widgetRegistry,
                    )?.view.id === "core.audioRecord"
                  }
                >
                  <AudioRecordSpace
                    controller={recorder}
                    value={props.row.value}
                    wired={props.row.linked}
                    readOnly={!current()}
                  />
                </Match>
                <Match
                  when={
                    appViewWidgetPresentation(
                      props.row,
                      props.app.widgetRegistry,
                    )?.view.id === "core.webcam"
                  }
                >
                  <WebcamSpace
                    value={props.row.value}
                    wired={props.row.linked}
                    readOnly={!current()}
                    carried={undefined}
                    covered={false}
                    ports={{
                      upload:
                        native === undefined
                          ? undefined
                          : (file, signal) =>
                              native.uploadMediaAsset(file, {
                                scope: "local",
                                kind: "media/image",
                                name: file.name,
                                signal,
                              }),
                      fetchBytes:
                        native === undefined
                          ? undefined
                          : (frame, signal) =>
                              native.fetchAssetBytes(frame.digest, signal),
                      size: () => ({
                        width: dimension("width"),
                        height: dimension("height"),
                      }),
                      commit,
                    }}
                  />
                </Match>
              </Switch>
            </CanvasEditorSpace>
          </div>
        );
      }}
    </Show>
  );
}

function ExposedSecretEditor(props: {
  readonly app: AppState;
  readonly row: Extract<ParamRow, { kind: "live" }>;
  readonly owner: ExposedWidgetEditorSession;
  readonly close: () => void;
  readonly onSaved: () => void;
}) {
  const backend = props.app.backendForTab(props.owner.tab);
  const generation = backend.connection.principalGeneration.get();
  const name = typeof props.row.value === "string" ? props.row.value : "";
  let live = true;
  onCleanup(() => {
    live = false;
  });
  const current = () =>
    live &&
    props.owner.current() &&
    backend.connection.principalGeneration.get() === generation;
  const requireCurrent = () => {
    if (!current()) throw new Error("Secret context changed");
  };
  const chooseName = async (chosen: string) => {
    requireCurrent();
    if (chosen === name) return;
    const command = parameterValueCommand(props.row, chosen);
    const outcome = await (props.owner.dispatchEdit?.(command) ??
      props.app.dispatchEditTo(props.owner.tab, command));
    if (!outcome.ok) throw new Error("Cannot choose this secret");
  };
  return (
    <ProductSecretDialog
      name={name}
      readNames={secretNamesRead(backend.connection)}
      contextKey={`${props.owner.tab.id}:${backend.id}:${generation}`}
      onRead={async (chosen) => {
        requireCurrent();
        return backend.connection.api.identity.secret(chosen);
      }}
      onUse={async (chosen) => {
        requireCurrent();
        if (!(await backend.connection.api.identity.secret(chosen)).set)
          throw new Error("Secret is not set");
        await chooseName(chosen);
      }}
      onSave={async (value, scope, chosen) => {
        requireCurrent();
        await backend.connection.api.identity.writeSecret(chosen, value, scope);
        await chooseName(chosen);
        if (chosen === name && current())
          props.app.store.resolveSecretErrors(backend.id, chosen);
      }}
      onRemove={async (chosen) => {
        requireCurrent();
        await backend.connection.api.identity.deleteSecret(chosen);
      }}
      onCancel={props.close}
      onSaved={props.onSaved}
    />
  );
}

function ExposedEditorSpace(props: {
  readonly app: AppState;
  readonly row: Extract<ParamRow, { kind: "live" }>;
  readonly owner: ExposedWidgetEditorSession;
  readonly close: () => void;
}) {
  const document = useSignal(props.owner.tab.store.document);
  const executions = useSignal(props.app.store.executions);
  const [sections, setSections] = createSignal<readonly string[]>([]);
  const node = () =>
    document().graphs[props.row.entry.graphId]!.nodes[props.row.entry.nodeId]!;
  const connectivity = () =>
    buildGraphConnectivity(document().graphs[props.row.entry.graphId]!)(
      node().id,
    );
  const backend = props.app.backendForTab(props.owner.tab);
  const native =
    backend.protocol === "dinkster" ? backend.connection : undefined;
  const view = () =>
    appViewWidgetPresentation(
      props.row,
      props.app.widgetRegistryForTab(props.owner.tab),
    )?.view.id;
  const partKey = (part: string) =>
    props.row.item.parts?.writes[part] ?? props.row.item.parts?.reads[part];
  const partWired = (part: string) => {
    const key = partKey(part);
    return key !== undefined && connectivity().isInputConnected(key);
  };
  const dispatch = (invocation: CommandInvocation) => {
    if (!props.owner.current()) return undefined;
    return (
      props.owner.dispatchEdit?.(invocation) ??
      props.app.dispatchEditTo(props.owner.tab, invocation)
    );
  };
  const inputs = () => {
    const schema = props.app
      .registryForTab(props.owner.tab)
      ?.resolve(node().type);
    return schema === undefined
      ? []
      : elabInputsOf(elaborateInterface(schema, node(), connectivity()));
  };
  const saveTargetParts = (): Parameters<
    typeof SaveTargetSpace
  >[0]["parts"] => {
    if (
      !props.row.editor ||
      props.row.item.parts?.writes["mount"] === undefined ||
      props.row.item.parts.writes["name"] === undefined
    )
      return undefined;
    return Object.fromEntries(
      ["mount", "name"].map((part) => {
        const key = props.row.item.parts!.writes[part]!;
        const input = inputs().find(
          (candidate) => valueKeyOf(candidate) === key,
        );
        return [
          part,
          {
            value:
              node().values[key] !== undefined
                ? node().values[key]
                : (input?.derivedValue ??
                  input?.automatic?.value ??
                  (input?.spec.widget === undefined
                    ? undefined
                    : effectiveWidgetDefault(input.spec.widget))),
            wired: connectivity().isInputConnected(key),
            readOnly:
              input === undefined ||
              input.readOnly ||
              input.inert ||
              input.kept !== undefined ||
              input.derivedValue !== undefined,
            disabled: input?.disabled === true,
          },
        ];
      }),
    ) as Parameters<typeof SaveTargetSpace>[0]["parts"];
  };
  const [mountRevision, setMountRevision] = createSignal(0);
  if (native !== undefined)
    onCleanup(
      native.onMountsChanged(() => setMountRevision((version) => version + 1)),
    );
  if (native !== undefined)
    onCleanup(
      native.principalGeneration.subscribe(() =>
        setMountRevision((version) => version + 1),
      ),
    );
  const fields = (): Parameters<typeof CameraAngleSpace>[0]["fields"] => {
    const schema = props.app
      .registryForTab(props.owner.tab)
      ?.resolve(node().type);
    const defaults = schema === undefined ? {} : defaultValuesOf(schema);
    const inputs =
      schema === undefined
        ? []
        : elabInputsOf(elaborateInterface(schema, node(), connectivity()));
    return Object.fromEntries(
      CAMERA_ANGLE_PARTS.map((part) => {
        const key = props.row.item.parts?.writes[part];
        const wired = key !== undefined && connectivity().isInputConnected(key);
        const input = inputs.find((candidate) => valueKeyOf(candidate) === key);
        const protectedPart =
          input === undefined ||
          input.readOnly ||
          input.disabled ||
          input.inert ||
          input.kept !== undefined ||
          input.derivedValue !== undefined;
        const value =
          key === undefined || wired
            ? undefined
            : (node().values[key] ?? defaults[key]);
        return [
          part,
          {
            value: typeof value === "number" ? value : undefined,
            wired: wired || protectedPart,
          },
        ];
      }),
    ) as Parameters<typeof CameraAngleSpace>[0]["fields"];
  };
  return (
    <ProductDialog
      title={props.row.label}
      onDismiss={props.close}
      testId="exposed-editor-space"
    >
      <CanvasEditorSpace>
        <Switch>
          <Match when={view() === "core.saveTarget"}>
            <SaveTargetSpace
              app={props.app}
              value={props.row.value}
              parts={saveTargetParts()}
              wired={props.row.linked}
              fetchMounts={(() => {
                mountRevision();
                return native === undefined
                  ? undefined
                  : savePlacesRead(native);
              })()}
              queue={() => undefined}
              commit={async (value) => {
                const parts = saveTargetParts();
                if (parts === undefined)
                  return (
                    (await dispatch(parameterValueCommand(props.row, value)))
                      ?.ok === true
                  );
                if (
                  typeof value !== "object" ||
                  value === null ||
                  Array.isArray(value)
                )
                  return false;
                const values: Record<string, Json> = {};
                for (const [part, name] of [
                  ["mount", "mount"],
                  ["name", "prefix"],
                ] as const) {
                  if (!Object.hasOwn(value, name)) continue;
                  if (
                    parts[part].wired ||
                    parts[part].readOnly ||
                    parts[part].disabled
                  )
                    return false;
                  values[props.row.item.parts!.writes[part]!] = (
                    value as JsonObject
                  )[name]!;
                }
                return (
                  (
                    await dispatch(
                      withMaterializeFrames(
                        props.row.entry.graphId,
                        props.row.entry.nodeId,
                        props.row.item.materialize,
                        {
                          command: "node.setValues",
                          params: {
                            graphId: props.row.entry.graphId,
                            nodeId: props.row.entry.nodeId,
                            values,
                          },
                        },
                      ),
                    )
                  )?.ok === true
                );
              }}
            />
          </Match>
          <Match when={view() === "core.curve"}>
            <CurveSpace
              value={
                isCurveValue(props.row.value) ? props.row.value : undefined
              }
              options={props.row.spec?.options ?? {}}
              histogramInput={
                typeof props.row.spec?.options["histogram"] !== "string"
                  ? "none"
                  : connectivity().isInputConnected(
                        props.row.spec.options["histogram"],
                      )
                    ? "wired"
                    : "unwired"
              }
              histogram={(() => {
                executions();
                return latestCurveHistogram(
                  props.app.executionForTab(props.owner.tab),
                  viewInstancePath(props.owner.tab) ?? [],
                  props.row.entry.nodeId,
                  props.row.entry.inputId,
                );
              })()}
              commit={(value) =>
                dispatch(
                  parameterValueCommand(props.row, value as unknown as Json),
                )
              }
            />
          </Match>
          <Match when={view() === "core.cameraAngle"}>
            <CameraAngleSpace
              fields={fields()}
              commit={(part, value) => {
                const inputId = props.row.item.parts?.writes[part];
                if (inputId === undefined || fields()[part].wired) return;
                dispatch(
                  withMaterializeFrames(
                    props.row.entry.graphId,
                    props.row.entry.nodeId,
                    props.row.item.materialize,
                    {
                      command: "node.setValue",
                      params: { ...props.row.entry, inputId, value },
                    },
                  ),
                );
              }}
            />
          </Match>
          <Match when={view() === "core.load3d"}>
            <Load3dSpace
              value={props.row.value}
              live
              onWake={() => undefined}
              captures={props.row.item.parts?.writes["state"] === undefined}
              cameraWired={partWired("camera_info")}
              placementWired={partWired("model_3d_info")}
              sourceKey={JSON.stringify([
                backend.id,
                ["model_file", "model_3d"].map((part) => {
                  const key = partKey(part);
                  return key === undefined
                    ? null
                    : (node().values[key] ?? null);
                }),
                (() => {
                  executions();
                  return partWired("model_3d") || partWired("model_file")
                    ? (props.app.executionForTab(props.owner.tab)?.key ?? null)
                    : null;
                })(),
              ])}
              openSections={sections()}
              ports={{
                open: (signal) =>
                  openLoad3dSource(
                    props.app,
                    props.owner.tab,
                    {
                      ...props.row.entry,
                      instancePath:
                        firstOccurrencePaths(document()).get(props.row.entry.graphId) ?? [],
                      parts: props.row.item.parts,
                    },
                    signal,
                  ),
                upload:
                  native === undefined
                    ? undefined
                    : (file, signal) =>
                        native.uploadMediaAsset(file, {
                          scope: "local",
                          kind: "media/video",
                          name: file.name,
                          signal,
                        }),
                commit: (value) =>
                  dispatch(parameterValueCommand(props.row, value)),
                setSection: (id, open) =>
                  setSections((current) =>
                    open
                      ? [...current.filter((key) => key !== id), id]
                      : current.filter((key) => key !== id),
                  ),
              }}
            />
          </Match>
        </Switch>
      </CanvasEditorSpace>
    </ProductDialog>
  );
}
