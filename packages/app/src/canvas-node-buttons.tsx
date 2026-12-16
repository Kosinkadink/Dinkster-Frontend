import { createEffect, createMemo, createSignal as createSolidSignal, Show, For, untrack, type Accessor, type Setter } from "solid-js"
import { sceneNodeTarget, defaultTokens, type Scene, type SceneNode } from "@dinkster/canvas"
import { createButtonPresses, type ButtonBox, type ButtonPlace } from "./button-presses.js"
import { ButtonAskForm, ButtonBoxView, ButtonLinkConfirm, type ScreenRect } from "./ButtonOverlays.js"
import { type AskRequest, type Json } from "@dinkster/core"
import { currentGraphId, type AppState, type Tab } from "./app-state.js"
import type { RowBox } from "./editors/row-placement.js"
import { type EditorTarget, type WidgetEditorState } from "./WidgetEditor.js"

/** What a node's declared buttons read from CanvasHost. */
export interface CanvasNodeButtonsHost {
  readonly props: { readonly app: AppState };
  readonly sceneVersion: Accessor<number>;
  readonly editorViewport: Accessor<{ x: number; y: number; scale: number }>;
  readonly canvasClientRect: Accessor<{ left: number; top: number; width: number; height: number }>;
  readonly activeTab: () => Tab | undefined;
  readonly editor: Accessor<WidgetEditorState | undefined>;
  readonly setEditor: Setter<WidgetEditorState | undefined>;
  readonly canvasEl: () => HTMLCanvasElement;
  readonly clientRectToWorld: (
    rect: DOMRect,
  ) => { x: number; y: number; width: number; height: number } | undefined;
  readonly buttonWorldRect: (
    place: ButtonPlace,
    notice?: boolean,
  ) => { x: number; y: number; width: number; height: number } | undefined;
  readonly buttonFieldBox: (place: ButtonPlace) => RowBox | undefined;
  readonly buttonScene: () => Scene | undefined;
  readonly editsRowsInPlace: () => boolean;
}

/**
 * A node's declared buttons: their presses, the boxes they leave, and the
 * list, form, editor or address a press opens at its button. CanvasHost
 * calls this once during setup and renders the returned overlays.
 */
export function createCanvasNodeButtons(host: CanvasNodeButtonsHost) {
  const {
    props,
    sceneVersion,
    editorViewport,
    canvasClientRect,
    activeTab,
    editor,
    setEditor,
    canvasEl,
    clientRectToWorld,
    buttonWorldRect,
    buttonFieldBox,
    buttonScene,
    editsRowsInPlace,
  } = host;
  // Declared buttons: their presses, the boxes they leave, and the list,
  // form, editor or address they open at the button.
  const [askForm, setAskForm] = createSolidSignal<{
    place: ButtonPlace;
    request: AskRequest;
    answer: (values: Readonly<Record<string, Json>> | undefined) => void;
  }>();
  const [linkConfirm, setLinkConfirm] = createSolidSignal<{
    place: ButtonPlace;
    url: string;
    answer: (open: boolean) => void;
  }>();
  const [buttonHover, setButtonHover] = createSolidSignal<{
    place: ButtonPlace;
    box: ButtonBox;
  }>();
  const buttonScreenRect = (
    place: ButtonPlace,
    notice = false,
  ): ScreenRect | undefined => {
    sceneVersion();
    const rect = buttonWorldRect(place, notice);
    if (rect === undefined) return undefined;
    const viewport = editorViewport();
    const canvas = canvasClientRect();
    return {
      x: canvas.left + rect.x * viewport.scale + viewport.x,
      y: canvas.top + rect.y * viewport.scale + viewport.y,
      width: rect.width * viewport.scale,
      height: rect.height * viewport.scale,
    };
  };
  /** Settles once: with the user's answer, or undefined when the press is cancelled. */
  const answerOnce = <T,>(
    signal: AbortSignal,
    open: (answer: (value: T | undefined) => void) => void,
    close: () => void,
  ): Promise<T | undefined> =>
    new Promise((resolve) => {
      let settled = false;
      const answer = (value: T | undefined): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        close();
        resolve(value);
      };
      const onAbort = (): void => answer(undefined);
      if (signal.aborted) {
        resolve(undefined);
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      open(answer);
    });
  /** The button each open press editor answers to, so it closes when its node goes. */
  const pressEditorPlaces = new WeakMap<EditorTarget, ButtonPlace>();
  /** The field editor an Ask form's row opened, which closes with the form. */
  let askRowTarget: EditorTarget | undefined;
  const buttonBodyRegions = new WeakMap<
    Tab,
    Map<string, (scene: Scene) => Scene>
  >();
  const buttonPresses = createButtonPresses(props.app, {
    projectScene: (place, scene) =>
      buttonBodyRegions
        .get(place.tab)
        ?.get(
          JSON.stringify([
            place.tab.store.doc.lineage,
            place.graphId,
            place.instancePath ?? [],
          ]),
        )?.(scene) ?? scene,
    edit: (request, signal) => {
      let target: Extract<EditorTarget, { kind: "local" }> | undefined;
      return answerOnce<Json>(
        signal,
        (answer) => {
          // A list opens in place, as a choice row's does: the button's row becomes its filter.
          const view = props.app
            .widgetRegistryForTab(request.place.tab)
            .kind(request.spec.widgetType)
            ?.defaultView(request.spec);
          const box =
            editsRowsInPlace() && view === "core.select"
              ? buttonFieldBox(request.place)
              : undefined;
          const rect = box?.rect ?? buttonWorldRect(request.place);
          if (rect === undefined) {
            answer(undefined);
            return;
          }
          target = {
            kind: "local",
            commit: answer,
            cancel: () => answer(undefined),
            ...(request.list ? { list: request.list } : {}),
          };
          pressEditorPlaces.set(target, request.place);
          setEditor({
            tab: request.place.tab,
            graphId: request.place.graphId,
            label: request.label,
            target,
            spec: request.spec,
            multiline: false,
            rect,
            ...(box === undefined
              ? {}
              : { inRow: { ...box, storedAtOpen: request.initial ?? null } }),
            initial: request.initial,
            ...(request.stagedFile ? { stagedFile: request.stagedFile } : {}),
          });
        },
        () => {
          if (target !== undefined && untrack(editor)?.target === target)
            setEditor(undefined);
        },
      );
    },
    // One form and one address question show at a time: a newer one closes the older as Cancel would.
    ask: (place, request, signal) => {
      let entry: ReturnType<typeof askForm>;
      return answerOnce<Readonly<Record<string, Json>>>(
        signal,
        (answer) => {
          untrack(askForm)?.answer(undefined);
          entry = { place, request, answer };
          setAskForm(entry);
        },
        () => {
          if (untrack(askForm) !== entry) return;
          setAskForm(undefined);
          if (
            askRowTarget !== undefined &&
            untrack(editor)?.target === askRowTarget
          )
            setEditor(undefined);
        },
      );
    },
    confirmLink: async (place, url, signal) => {
      let entry: ReturnType<typeof linkConfirm>;
      return (
        (await answerOnce<boolean>(
          signal,
          (answer) => {
            untrack(linkConfirm)?.answer(false);
            entry = { place, url, answer: (open: boolean) => answer(open) };
            setLinkConfirm(entry);
          },
          () => {
            if (untrack(linkConfirm) === entry) setLinkConfirm(undefined);
          },
        )) === true
      );
    },
  });
  // A list or editor a press opened closes, as Cancel would, when its node leaves the view.
  createEffect(() => {
    const current = editor();
    const place =
      current === undefined ? undefined : pressEditorPlaces.get(current.target);
    if (
      current !== undefined &&
      place !== undefined &&
      buttonScreenRect({ ...place, menu: true }) === undefined
    ) {
      untrack(() => current.target.kind === "local" && current.target.cancel());
    }
  });
  // An editor a press opened and something else replaced hands nothing back.
  let lastEditor: WidgetEditorState | undefined;
  createEffect(() => {
    const current = editor();
    if (
      lastEditor !== undefined &&
      lastEditor !== current &&
      lastEditor.target.kind === "local"
    )
      lastEditor.target.cancel();
    lastEditor = current;
  });
  const buttonPlaceOf = (
    tab: Tab,
    nodeId: string,
    button: string,
    menu = false,
    label?: string,
  ): ButtonPlace => {
    const scene = buttonScene();
    const target = sceneNodeTarget(
      scene ?? { graphId: currentGraphId(tab) },
      scene?.nodes.find((node) => node.id === nodeId) ?? { id: nodeId },
    );
    return {
      tab,
      graphId: target.graphId,
      nodeId: target.nodeId,
      button,
      ...(label !== undefined ? { label } : {}),
      ...(menu ? { menu: true as const } : {}),
      ...(target.instancePath.length > 0
        ? { instancePath: target.instancePath }
        : {}),
    };
  };
  const buttonAvailabilityOf = buttonPresses.availability;
  // A form or address whose node left the view is closed, as Cancel would.
  createEffect(() => {
    const form = askForm();
    if (
      form !== undefined &&
      buttonScreenRect({ ...form.place, menu: true }) === undefined
    )
      untrack(() => form.answer(undefined));
    const confirm = linkConfirm();
    if (confirm !== undefined && buttonScreenRect(confirm.place) === undefined)
      untrack(() => confirm.answer(false));
  });
  const buttonNodeOf = (place: ButtonPlace): SceneNode | undefined => {
    const tab = activeTab();
    if (
      tab === undefined ||
      (place.tab !== tab &&
        props.app.liveTabContinuing(place.tab.store) !== tab)
    )
      return undefined;
    const scene = buttonScene();
    return scene?.nodes.find((node) => {
      const target = sceneNodeTarget(scene, node);
      return (
        target.graphId === place.graphId &&
        target.nodeId === place.nodeId &&
        JSON.stringify(target.instancePath) ===
          JSON.stringify(place.instancePath ?? [])
      );
    });
  };
  const shownOnThisGraph = (place: ButtonPlace): boolean =>
    buttonNodeOf(place) !== undefined;
  const buttonBoxHeights = new WeakMap<ButtonBox, number>();
  const [buttonBoxMeasureVersion, setButtonBoxMeasureVersion] =
    createSolidSignal(0);
  const buttonNoticeHeights = createMemo(
    () => {
      buttonBoxMeasureVersion();
      const heights: Record<string, Record<string, number>> = {};
      const scale = editorViewport().scale;
      for (const state of buttonPresses.states().values()) {
        const node = buttonNodeOf(state.place);
        if (state.box === undefined || state.place.menu || node === undefined)
          continue;
        const height = buttonBoxHeights.get(state.box);
        if (height !== undefined)
          (heights[node.id] ??= {})[state.place.button] = height / scale;
      }
      return heights;
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const measureButtonBox = (box: ButtonBox, height: number): void => {
    if (buttonBoxHeights.get(box) === height) return;
    buttonBoxHeights.set(box, height);
    setButtonBoxMeasureVersion((version) => version + 1);
  };
  const overlays = () => (
    <>
      <For
        each={[...buttonPresses.states().values()].filter(
          (state) => state.box !== undefined && shownOnThisGraph(state.place),
        )}
      >
        {(state) => (
          <Show when={buttonScreenRect(state.place, true)}>
            {(rect) => (
              <ButtonBoxView
                box={state.box!}
                under={rect()}
                {...(state.place.menu
                  ? {}
                  : {
                      gap:
                        defaultTokens.rowGeometry.fieldInsetY *
                        editorViewport().scale,
                      onHeight: (height: number) =>
                        measureButtonBox(state.box!, height),
                    })}
              />
            )}
          </Show>
        )}
      </For>
      {/* A menu button has no row to draw its work on, so it shows under its node with Cancel. */}
      <For
        each={[...buttonPresses.states().values()].filter(
          (state) =>
            state.place.menu &&
            state.box === undefined &&
            shownOnThisGraph(state.place),
        )}
      >
        {(state) => (
          <Show when={buttonScreenRect(state.place)}>
            {(rect) => (
              <ButtonBoxView
                box={{
                  tone: "info",
                  message: `${state.busy ?? state.place.label ?? state.place.button}...`,
                }}
                under={rect()}
                testId="button-menu-working"
                onCancel={() => buttonPresses.cancel(state.place)}
              />
            )}
          </Show>
        )}
      </For>
      <Show when={buttonHover()} keyed>
        {(hover) => (
          <Show
            when={
              shownOnThisGraph(hover.place)
                ? buttonScreenRect(hover.place)
                : undefined
            }
          >
            {(rect) => (
              <ButtonBoxView
                box={hover.box}
                under={rect()}
                testId="button-reason"
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={askForm()} keyed>
        {(form) => (
          <Show when={(sceneVersion(), buttonFieldBox(form.place))}>
            {(box) => (
              <ButtonAskForm
                request={form.request}
                box={box()}
                menu={form.place.menu === true}
                viewport={editorViewport}
                boundary={canvasEl().parentElement!}
                widgetKind={(type) =>
                  props.app.widgetRegistryForTab(form.place.tab).kind(type)
                }
                editRow={(row, at, value, set) => {
                  const world = clientRectToWorld(at.row);
                  const formWorld = clientRectToWorld(at.form);
                  if (world === undefined || formWorld === undefined) return;
                  const spec = row.widget;
                  // The rows a node edits in place open in place here too; the form stands for the node.
                  const view =
                    spec === undefined
                      ? undefined
                      : props.app
                          .widgetRegistryForTab(form.place.tab)
                          .kind(spec.widgetType)
                          ?.defaultView(spec);
                  const inRow =
                    view !== undefined &&
                    editsRowsInPlace() &&
                    [
                      "core.number",
                      "core.slider",
                      "core.line",
                      "core.color",
                      "core.integerColor",
                      "core.select",
                    ].includes(view);
                  // A form drawn at normal size while zoomed out spans more of the world than it covers on screen.
                  const zoom = Math.max(1, editorViewport().scale);
                  askRowTarget = {
                    kind: "local",
                    commit: set,
                    cancel: () => {},
                  };
                  setEditor({
                    tab: form.place.tab,
                    graphId: form.place.graphId,
                    label: row.displayName ?? row.id,
                    target: askRowTarget,
                    spec,
                    multiline: false,
                    rect: inRow
                      ? {
                          x: world.x,
                          y: world.y,
                          width: at.row.width / zoom,
                          height: at.row.height / zoom,
                        }
                      : world,
                    ...(inRow
                      ? {
                          inRow: {
                            look: box().look,
                            nodeTop: formWorld.y,
                            nodeBottom: formWorld.y + formWorld.height,
                            nodeLeft: formWorld.x,
                            nodeRight: formWorld.x + formWorld.width,
                            storedAtOpen: value ?? null,
                            ...(row.tooltip === undefined
                              ? {}
                              : { help: row.tooltip }),
                          },
                        }
                      : {}),
                    initial: value,
                  });
                }}
                onAnswer={form.answer}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={linkConfirm()} keyed>
        {(confirm) => (
          <Show when={buttonScreenRect(confirm.place)}>
            {(rect) => (
              <ButtonLinkConfirm
                url={confirm.url}
                under={rect()}
                onAnswer={confirm.answer}
              />
            )}
          </Show>
        )}
      </Show>
    </>
  );
  return {
    askForm,
    linkConfirm,
    setButtonHover,
    buttonScreenRect,
    buttonBodyRegions,
    buttonPresses,
    buttonPlaceOf,
    buttonAvailabilityOf,
    buttonNodeOf,
    shownOnThisGraph,
    buttonNoticeHeights,
    overlays,
  };
}
