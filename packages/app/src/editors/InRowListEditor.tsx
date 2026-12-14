import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Component,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import {
  effectiveWidgetDefault,
  formatWidgetValue,
  jsonSameValue,
  type Json,
} from "@dinkster/core";
import { defaultTokens, presentedType } from "@dinkster/canvas";
import type { MountSettings } from "@dinkster/client";
import {
  createPageLoad,
  subscribeStoreKey,
  CanvasListSideLink,
  CanvasRowList,
  ProductRepeatChoiceLabel,
  CanvasSidePart,
  canvasListLayout,
  canvasListBox,
  type CanvasListAction,
  type CanvasListLayout,
  type CanvasListOption,
  type CanvasListStatus,
} from "@dinkster/ui";
import { comboOptions } from "../app-view-rows.js";
import {
  comboMenuEntries,
  comboRenderWindow,
  type ComboOption,
  type ComboRenderWindow,
} from "../combo-search.js";
import type { WidgetEditorImplementationProps } from "../WidgetEditorController.js";
import { createRemoteCombo } from "./ComboEditorImplementation.js";
import { ComboOptionsEditor } from "./ComboOptionsEditor.js";
import { placeRow, rowPlacement, visibleCanvas } from "./row-placement.js";
import { useAppMessage } from "../locale.js";
import { savePlacesRead, placeLabel } from "../storage-places.js";
import { engineMountSettingsRead } from "../engine-reads.js";
import X from "lucide-solid/icons/x";
import RotateCw from "lucide-solid/icons/rotate-cw";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import Pencil from "lucide-solid/icons/pencil";

/**
 * What a declared lookup has for the open row, owned by the host. The list
 * shows it and asks for a refresh; it never calls the lookup itself and
 * never changes the stored value from a result. `state` always answers for
 * the row's current stored arguments.
 */
export type RowListLookupState =
  /** An input's value is not known yet, or with `check` its file is not checked yet. */
  | { readonly kind: "waiting"; readonly input: string; readonly check?: true }
  /** The first call for these arguments, with nothing to show. */
  | { readonly kind: "loading" }
  /** `refreshing` marks an answer shown while it is asked again. */
  | {
      readonly kind: "ready" | "stale";
      readonly options: readonly ComboOption[];
      readonly refreshing: boolean;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: RowListLookupFailure;
      readonly refreshing: boolean;
    }
  /** Asked too often: keeps what it showed; Refresh may be tried again. */
  | { readonly kind: "paused"; readonly options?: readonly ComboOption[] }
  | { readonly kind: "off" };

export type RowListLookupFailure =
  | "failed"
  | "timeout"
  | "wrong-shape"
  | "offline";

/** A few words on the status line; the author's details go to the doctor. */
const FAILURE_TEXT: Readonly<Record<RowListLookupFailure, string>> = {
  failed: "choiceList.loadFailed",
  timeout: "choiceList.timedOut",
  "wrong-shape": "choiceList.loadFailed",
  offline: "choiceList.offline",
};

/** One sentence per failure for the side part's problem line. */
const FAILURE_REASON: Readonly<Record<RowListLookupFailure, string>> = {
  failed: "choiceList.packFailed",
  timeout: "choiceList.packTimedOut",
  "wrong-shape": "choiceList.wrongShape",
  offline: "choiceList.backendOffline",
};

export interface RowListLookup {
  readonly state: () => RowListLookupState;
  /** The one request behind Refresh and Try again. */
  readonly refresh: () => unknown;
}

type LookupProvider = (
  props: WidgetEditorImplementationProps,
) => RowListLookup | undefined;
let lookupProvider: LookupProvider | undefined;

/** Lets the host's lookup service feed lists from declared lookups. */
export function provideRowListLookups(
  provider: LookupProvider | undefined,
): void {
  lookupProvider = provider;
}

/** Where the keyboard is besides the filter: Alt+Down and Alt+Up walk these. */
type Zone =
  | { readonly kind: "list" }
  | { readonly kind: "action"; readonly id: string }
  | { readonly kind: "default" }
  | { readonly kind: "filter" };

/**
 * A choice row edited in its own row on the canvas: the row's value becomes a
 * filter and one list opens with it. Opening, filtering, moving the
 * highlight, refreshing or leaving with Tab never stores; Enter or a click on
 * an entry stores that entry once, as one undo step, and the keyboard stays
 * on the row. A stored value missing from the options is kept and marked in
 * the side part, never added as an option.
 */
export const InRowListImplementation: Component<
  WidgetEditorImplementationProps & { multiple?: boolean }
> = (props) => {
  const host = props.editor;
  const ed = host.ed;
  const spec = ed.spec!;
  const repeatPin =
    ed.target.kind === "input" ? ed.target.repeatPin : undefined;
  const label = ed.label || repeatPin?.side || "";
  const repeatColor =
    repeatPin === undefined
      ? undefined
      : presentedType(defaultTokens, repeatPin.type ?? { kind: "wildcard" })
          .color;
  const multi = props.multiple === true;
  const inRow: NonNullable<typeof ed.inRow> = ed.inRow ?? {
    look: "original",
    get nodeTop() {
      return ed.rect.y;
    },
    get nodeBottom() {
      return ed.rect.y + ed.rect.height;
    },
    storedAtOpen: ed.initial ?? null,
  };
  const bounds = visibleCanvas(host.boundary);
  const message = useAppMessage();
  const mount = ed.viewId === "core.mount";
  const mounts = createPageLoad<MountSettings>();
  const mountSettings = mounts.value;
  let live = true;
  onCleanup(() => {
    live = false;
  });
  const loadMounts = (): void => {
    const backend = host.app.backendForTab(ed.tab);
    void mounts.load(
      backend.protocol === "dinkster"
        ? savePlacesRead(backend.connection)
        : () => Promise.reject(new Error("Mounts unavailable")),
      { retainValue: backend.protocol === "dinkster" },
    );
  };
  if (mount) {
    loadMounts();
    const backend = host.app.backendForTab(ed.tab);
    if (backend.protocol === "dinkster") {
      const baseSettings = engineMountSettingsRead(backend.connection);
      onCleanup(
        subscribeStoreKey(
          baseSettings.retained.owner,
          baseSettings.retained.key,
          loadMounts,
        ),
      );
    }
    const connection = backend.connection;
    onCleanup(connection.principalGeneration.subscribe(loadMounts));
  }

  const declared = comboOptions(spec);
  const [authoredOptions, setAuthoredOptions] =
    createSignal<readonly ComboOption[]>();
  // A press's Pick updates its list in place so retry keeps the filter and focus.
  const pickList = ed.target.kind === "local" ? ed.target.list : undefined;
  const [selectedValues, setSelectedValues] = createSignal<Json[]>(
    Array.isArray(ed.initial) ? ed.initial : [],
  );
  let selectionGeneration = 0;
  if (multi && ed.target.kind === "input") {
    const target = ed.target;
    onCleanup(
      ed.tab.store.document.subscribe((doc) => {
        const value =
          doc.graphs[target.familyOwner?.graphId ?? ed.graphId]?.nodes[
            target.familyOwner?.nodeId ?? target.nodeId
          ]?.values[target.familyOwner?.valueKey ?? target.valueKey] ??
          effectiveWidgetDefault(spec);
        const values = Array.isArray(value) ? value : [];
        if (!jsonSameValue(selectedValues(), values)) selectionGeneration++;
        setSelectedValues(values);
      }),
    );
  }
  const remote =
    spec.remote === undefined
      ? undefined
      : createRemoteCombo(props, multi, () => selectionGeneration);
  const lookup: RowListLookup | undefined =
    (remote === undefined
      ? undefined
      : {
          state: (): RowListLookupState => {
            const state = remote.remote();
            if (state === undefined)
              return {
                kind: "unavailable",
                reason: "offline",
                refreshing: false,
              };
            if (state.state === "loading") return { kind: "loading" };
            if (state.state === "unavailable")
              return {
                kind: "unavailable",
                reason: "failed",
                refreshing: false,
              };
            return {
              kind: state.state,
              options: state.options,
              refreshing: state.refreshing,
            };
          },
          refresh: () => remote.load(true),
        }) ??
    lookupProvider?.(props) ??
    (pickList === undefined
      ? undefined
      : {
          state: () =>
            pickList.state === "failed"
              ? { kind: "unavailable", reason: "failed", refreshing: false }
              : pickList.state === "paused"
                ? { kind: "paused", options: pickList.options }
                : {
                    kind: pickList.state,
                    options: pickList.options,
                    refreshing: false,
                  },
          refresh: () => pickList.retry?.(),
        });
  const [retryState, setRetryState] = createSignal<RowListLookupState>();
  const lookupState = (): RowListLookupState | undefined =>
    retryState() ?? lookup?.state();
  const retryLookup = async () => {
    if (retryState() || !lookup) return;
    const state = lookup.state();
    if (state.kind !== "stale" && state.kind !== "unavailable") return;
    setRetryState({ ...state, refreshing: true });
    try {
      await lookup.refresh();
    } finally {
      setRetryState(undefined);
    }
  };
  const stored = mount ? (ed.initial ?? "") : ed.initial;
  const options = createMemo<readonly ComboOption[]>(() => {
    if (mount) {
      const settings = mountSettings();
      if (settings === undefined) return [];
      const ready = settings.mounts.filter(
        (entry) =>
          entry.mode === "readwrite" &&
          entry.state === "ready" &&
          !entry.saveError,
      );
      const available = ready.map((entry) => ({
        value: entry.id,
        label: placeLabel(message, entry),
      }));
      return [
        ...(typeof stored === "string" &&
        stored !== "" &&
        !ready.some((entry) => entry.id === stored)
          ? [
              {
                value: stored,
                label: stored,
                info: message("mountWidget.notAvailable"),
              },
            ]
          : []),
        { value: "", label: message("mountWidget.default") },
        ...available,
      ];
    }
    const state = lookupState();
    if (state === undefined) return authoredOptions() ?? declared;
    if (state.kind === "ready" || state.kind === "stale") return state.options;
    if (state.kind === "paused") return state.options ?? [];
    return [];
  });
  const isStored = (option: ComboOption): boolean =>
    multi
      ? selectedValues().some((value) => jsonSameValue(value, option.value))
      : option.value === stored;
  const storedOption = (): ComboOption | undefined => options().find(isStored);
  const missing = (): boolean =>
    !mount &&
    (multi
      ? selectedValues().some(
          (value) =>
            !options().some((option) => jsonSameValue(option.value, value)),
        )
      : stored !== undefined &&
        stored !== null &&
        storedOption() === undefined) &&
    (lookupState() === undefined ||
      ["ready", "stale", "paused"].includes(lookupState()!.kind));

  const [query, setQuery] = createSignal("");
  const [folder, setFolder] = createSignal<readonly string[]>([]);
  const entries = createMemo(() =>
    comboMenuEntries(options(), folder(), query()),
  );
  // A folder's entries start with a way back to its parent while nothing is typed.
  const back = (): boolean => folder().length > 0 && query().trim() === "";
  const count = (): number => entries().length + (back() ? 1 : 0);
  const savedIndex = (): number | undefined => {
    const found = entries().findIndex((entry) =>
      entry.kind === "option"
        ? isStored(entry.option)
        : storedOption()
            ?.folder?.split("/")
            .slice(0, entry.path.length)
            .join("/") === entry.path.join("/"),
    );
    return found < 0 ? undefined : found + (back() ? 1 : 0);
  };
  const [highlight, setHighlightIndex] = createSignal<number | undefined>();
  // The highlighted option's value, so a new answer keeps the highlight on it.
  let highlightedValue: Json | undefined;
  const setHighlight = (index: number | undefined): void => {
    setHighlightIndex(index);
    const entry =
      index === undefined ? undefined : untrack(() => entryAt(index));
    highlightedValue =
      entry?.kind === "option" ? (entry.option.value as Json) : undefined;
  };
  const entryAt = (index: number) => {
    if (back() && index === 0) return { kind: "back" as const };
    return entries()[index - (back() ? 1 : 0)];
  };
  setHighlight(savedIndex() ?? (count() > 0 ? 0 : undefined));
  createEffect(
    on(
      [options, count],
      () => {
        const total = count();
        const found =
          highlightedValue === undefined
            ? -1
            : entries().findIndex(
                (entry) =>
                  entry.kind === "option" &&
                  entry.option.value === highlightedValue,
              );
        setHighlight(
          found >= 0
            ? found + (back() ? 1 : 0)
            : total > 0
              ? Math.min(highlight() ?? savedIndex() ?? 0, total - 1)
              : undefined,
        );
      },
      { defer: true },
    ),
  );
  const [zone, setZone] = createSignal<Zone>({ kind: "list" });

  const window = createMemo<ComboRenderWindow, undefined>(
    (previous) => {
      const total = count();
      const index = highlight() ?? 0;
      if (
        previous !== undefined &&
        previous.end + previous.hiddenAfter === total &&
        index >= previous.start &&
        index < previous.end
      )
        return previous;
      return comboRenderWindow(total, index);
    },
    undefined,
    {
      equals: (a, b) =>
        a.start === b.start &&
        a.end === b.end &&
        a.hiddenAfter === b.hiddenAfter,
    },
  );
  const duplicates = createMemo(() => {
    const seen = new Map<string, number>();
    for (const option of options())
      seen.set(option.label, (seen.get(option.label) ?? 0) + 1);
    return seen;
  });
  const listOption = (
    option: ComboOption,
    index: number,
    searching: boolean,
  ): CanvasListOption => {
    const parts = [
      searching ? option.folder : undefined,
      mount ? undefined : option.info,
    ].filter((part): part is string => part !== undefined && part !== "");
    // Two options with one label and nothing else to tell them apart show their values.
    if (parts.length === 0 && (duplicates().get(option.label) ?? 0) > 1)
      parts.push(JSON.stringify(option.value));
    return {
      key: `option:${mount || remote !== undefined ? JSON.stringify(option.value) : index}`,
      label: option.label,
      ...(repeatPin === undefined
        ? {}
        : {
            labelContent: (
              <ProductRepeatChoiceLabel
                value={String(option.value)}
                label={option.label}
                color={repeatColor!}
                shape={
                  option.value === "last" || option.value === "element"
                    ? "circle"
                    : "diamond"
                }
              />
            ),
          }),
      ...(mount && option.info !== undefined ? { suffix: option.info } : {}),
      ...(parts.length > 0 ? { detail: parts.join(" / ") } : {}),
      ...(isStored(option) ? { saved: true } : {}),
    };
  };
  const listed = createMemo<readonly CanvasListOption[]>(() => {
    const all: CanvasListOption[] = [];
    if (back())
      all.push({
        key: "back",
        label: message("choiceList.parent"),
        kind: "back",
      });
    const searching = query().trim() !== "";
    entries().forEach((entry, index) => {
      if (entry.kind === "folder") {
        all.push({
          key: `folder:${entry.path.join("/")}`,
          label: entry.label,
          kind: "folder",
        });
        return;
      }
      all.push(listOption(entry.option, index, searching));
    });
    return all;
  });
  const [shown, setShown] = createStore<CanvasListOption[]>([]);
  createEffect(() =>
    setShown(
      reconcile(listed().slice(window().start, window().end), { key: "key" }),
    ),
  );
  const target = ed.target;
  const store = (value: Json): void => {
    if (props.commitPending()) return;
    if (multi) {
      void props.commitValue(value, false).then((accepted) => {
        if (accepted && live && target.kind === "local") {
          selectionGeneration++;
          setSelectedValues(Array.isArray(value) ? value : []);
        }
      });
      return;
    }
    if (value === stored) {
      props.close();
      return;
    }
    void props.commitValue(mount && value === "" ? null : value);
  };
  const openFolder = (path: readonly string[]): void => {
    setFolder(path);
    setHighlight(path.length > 0 ? 1 : 0);
  };
  const activate = (index: number): void => {
    const entry = entryAt(index);
    if (entry === undefined) return;
    if (entry.kind === "back") openFolder(folder().slice(0, -1));
    else if (entry.kind === "folder") openFolder(entry.path);
    else {
      const value = entry.option.value;
      store(
        multi
          ? isStored(entry.option)
            ? selectedValues().filter((item) => !jsonSameValue(item, value))
            : [...selectedValues(), value]
          : value,
      );
    }
  };

  const [authoring, setAuthoring] = createSignal(false);
  const editable =
    spec.remote === undefined &&
    spec.editableOptions === true &&
    ed.target.kind === "input" &&
    ed.target.optionsTarget !== undefined;
  const refreshing = (): boolean => {
    const state = lookupState();
    return (
      state?.kind === "loading" ||
      ((state?.kind === "ready" ||
        state?.kind === "stale" ||
        state?.kind === "unavailable") &&
        state.refreshing)
    );
  };
  const actions = createMemo<CanvasListAction[]>(() => {
    const list: CanvasListAction[] = [];
    if (query().trim() !== "" && entries().length === 0 && options().length > 0)
      list.push({
        id: "clear",
        label: message("choiceList.clearFilter"),
        icon: X,
        onClick: () => {
          setQuery("");
          setHighlight(savedIndex() ?? 0);
        },
      });
    const state = lookupState();
    // After a failure, Try again stands where Refresh stood.
    const tryAgain = state?.kind === "stale" || state?.kind === "unavailable";
    if (
      lookup !== undefined &&
      state?.kind !== "waiting" &&
      state?.kind !== "off" &&
      !tryAgain &&
      !refreshing() &&
      (remote === undefined || spec.remote?.refreshButton === true)
    )
      list.push({
        id: "refresh",
        label: message("choiceList.refresh"),
        icon: RotateCw,
        onClick: () => lookup.refresh(),
      });
    if (editable)
      list.push({
        id: "edit",
        label: message("choiceList.edit"),
        icon: Pencil,
        onClick: () => {
          inRow.handOff?.();
          setAuthoring(true);
        },
      });
    return list;
  });
  const status = createMemo<CanvasListStatus | undefined>(() => {
    if (mount)
      return mounts.error() !== undefined
        ? {
            tone: "error",
            text: message("mountWidget.loadFailed"),
            action: {
              id: "retry",
              label: message("common.tryAgain"),
              icon: RotateCcw,
              retry: true,
              pending: mounts.pending(),
              onClick: loadMounts,
            },
          }
        : mounts.loading()
          ? { tone: "busy", text: message("mountWidget.loading") }
          : undefined;
    const state = lookupState();
    if (state === undefined || lookup === undefined) return undefined;
    const tryAgain = {
      id: "retry",
      label: message("common.tryAgain"),
      icon: RotateCcw,
      retry: true,
      pending: refreshing(),
      onClick: retryLookup,
    };
    switch (state.kind) {
      case "waiting":
        return {
          tone: "notice",
          text: message(
            state.check === true ? "choiceList.checking" : "choiceList.waiting",
            { input: state.input },
          ),
        };
      case "loading":
        return remote !== undefined && !remote.loading()
          ? undefined
          : { tone: "busy", text: message("choiceList.loading") };
      case "off":
        return { tone: "notice", text: message("choiceList.preview") };
      case "paused":
        return { tone: "notice", text: message("choiceList.paused") };
      case "unavailable":
        return {
          tone: "error",
          text: message(FAILURE_TEXT[state.reason]),
          action: tryAgain,
        };
      case "stale":
        return {
          tone: "warning",
          text: message("choiceList.refreshFailed"),
          action: tryAgain,
        };
      case "ready":
        return state.refreshing
          ? { tone: "busy", text: message("choiceList.refreshing") }
          : undefined;
    }
  });
  const empty = (): string | undefined => {
    if (mount && mountSettings() === undefined) return undefined;
    const state = lookupState();
    if (
      state !== undefined &&
      state.kind !== "ready" &&
      state.kind !== "stale" &&
      state.kind !== "paused"
    )
      return undefined;
    return message(
      options().length === 0 ? "choiceList.empty" : "choiceList.noMatch",
    );
  };

  // The declared default, stored by its link even when the current options
  // do not hold it: a choice the person makes, checked like any other.
  // A press's Pick has nothing stored and no default.
  const defaultValue =
    repeatPin !== undefined ||
    mount ||
    (inRow.recordSelectionDepth ?? 0) > 0 ||
    (ed.target.kind === "local" && stored === undefined)
      ? undefined
      : effectiveWidgetDefault(spec);
  const storeDefault = (): void => {
    if (defaultValue === undefined) return;
    store(defaultValue as Json);
  };

  // Alt+Down walks the list, each action, the default link and the filter;
  // Alt+Up walks back.
  const zones = (): Zone[] => [
    { kind: "list" },
    ...(status()?.action !== undefined
      ? [{ kind: "action" as const, id: status()!.action!.id }]
      : []),
    ...actions().map((action) => ({ kind: "action" as const, id: action.id })),
    ...(defaultValue === undefined || placement().sideHidden
      ? []
      : [{ kind: "default" as const }]),
    ...(repeatPin === undefined ? [{ kind: "filter" as const }] : []),
  ];
  const sameZone = (a: Zone, b: Zone): boolean =>
    a.kind === b.kind &&
    (a.kind !== "action" || (b.kind === "action" && a.id === b.id));
  // An action that goes away once used, such as Clear filter, gives the keyboard back to the list.
  createEffect(() => {
    const current = zone();
    if (
      current.kind === "action" &&
      !zones().some((candidate) => sameZone(candidate, current))
    )
      setZone({ kind: "list" });
  });
  const cycle = (direction: 1 | -1): void => {
    const all = zones();
    const at = all.findIndex((candidate) => sameZone(candidate, zone()));
    setZone(all[((at < 0 ? 0 : at) + direction + all.length) % all.length]!);
  };
  const runZone = (): boolean => {
    const current = zone();
    if (current.kind === "default") {
      storeDefault();
      return true;
    }
    if (current.kind === "action") {
      const action = [status()?.action, ...actions()].find(
        (item) => item?.id === current.id,
      );
      if (action !== undefined && action.disabled !== true) action.onClick();
      return true;
    }
    return current.kind === "filter";
  };

  createEffect(() => {
    if (authoring()) return;
    host.bindClickAway?.(() => {
      if (props.commitPending()) return false;
      props.close();
      return true;
    });
  });
  onCleanup(() => host.bindClickAway?.(undefined));

  const onKeyDown = (event: KeyboardEvent): void => {
    // A composed character is typed into the filter; its keys pick nothing.
    if (event.isComposing) return;
    const total = count();
    const move = (index: number): void => {
      event.preventDefault();
      setZone({ kind: "list" });
      if (total > 0) setHighlight(Math.max(0, Math.min(total - 1, index)));
    };
    if (
      event.altKey &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      event.preventDefault();
      cycle(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "ArrowDown") move((highlight() ?? -1) + 1);
    else if (event.key === "ArrowUp") move((highlight() ?? 1) - 1);
    else if (event.key === "Home" && !event.shiftKey) move(0);
    else if (event.key === "End" && !event.shiftKey) move(total - 1);
    else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      // Ctrl+Enter runs with the stored value; the highlight is not a pick.
      event.preventDefault();
      if (props.commitPending()) return;
      props.close();
      const queue = host.app.commands.get("workflow.queue");
      if (queue?.enabled?.() !== false) queue?.run();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (zone().kind !== "list") {
        runZone();
        return;
      }
      const index = highlight();
      if (index !== undefined) activate(index);
    } else if (event.key === "Escape") {
      event.preventDefault();
      props.close();
    } else if (event.key === "Tab") {
      // Tab keeps the stored value and moves to the next or previous row.
      event.preventDefault();
      if (props.commitPending() || target.kind !== "input") return;
      props.close();
      host.moveRow?.(
        { nodeId: target.nodeId, valueKey: target.valueKey },
        event.shiftKey ? -1 : 1,
      );
    } else if (
      event.key === "Backspace" &&
      query() === "" &&
      folder().length > 0
    ) {
      event.preventDefault();
      openFolder(folder().slice(0, -1));
    }
  };
  const onQuery = (text: string): void => {
    setQuery(text);
    setZone({ kind: "list" });
    if (text.trim() === "")
      setHighlight(savedIndex() ?? (count() > 0 ? 0 : undefined));
    else setHighlight(count() > 0 ? 0 : undefined);
  };

  // The highlighted name in full, beside the list, when the list cuts it short.
  let frame!: HTMLDivElement;
  const [cut, setCut] = createSignal<{
    readonly label: string;
    readonly detail?: string;
  }>();
  createEffect(() => {
    void [highlight(), ...shown];
    queueMicrotask(() => {
      const active = frame?.querySelector<HTMLElement>(
        '.dinkster-canvas-list-option[data-active="true"]',
      );
      const name = active?.querySelector<HTMLElement>(
        ".dinkster-canvas-list-label",
      );
      const detail = active?.querySelector<HTMLElement>(
        ".dinkster-canvas-list-detail",
      );
      const clipped = (element: HTMLElement | null | undefined) =>
        element != null && element.scrollWidth > element.clientWidth;
      setCut(
        name != null && (clipped(name) || clipped(detail))
          ? {
              label: name.textContent ?? "",
              ...(detail?.textContent ? { detail: detail.textContent } : {}),
            }
          : undefined,
      );
    });
  });

  const [inspection, setInspection] = createSignal<readonly CanvasListOption[]>(
    [],
  );
  const openingOptions = untrack((): readonly CanvasListOption[] => [
    ...(options().some((option) => option.folder)
      ? [
          {
            key: "back",
            label: message("choiceList.parent"),
            kind: "back" as const,
          },
        ]
      : []),
    ...options().flatMap((option, index): CanvasListOption[] => [
      listOption(option, index, false),
      listOption(option, index, true),
      ...(option.folder
        ?.split("/")
        .map((label) => ({
          key: `folder:${label}`,
          label,
          kind: "folder" as const,
        })) ?? []),
    ]),
  ]);
  createEffect(() => {
    const candidates = openingOptions;
    void bounds();
    let disposed = false;
    const measure = (): void => {
      if (disposed || !frame) return;
      const option = frame.querySelector<HTMLElement>(
        ".dinkster-canvas-list-option",
      );
      const label = option?.querySelector<HTMLElement>(
        ".dinkster-canvas-list-label",
      );
      if (!option || !label || option.clientWidth === 0) {
        setInspection([]);
        return;
      }
      const style = getComputedStyle(option);
      const textStyle = getComputedStyle(label);
      const context = document.createElement("canvas").getContext("2d")!;
      const labelFont = `${textStyle.fontWeight} ${textStyle.fontSize} ${textStyle.fontFamily}`;
      const detailFont = `${textStyle.fontWeight} ${style.getPropertyValue("--dinkster-type-metadata-size")} ${textStyle.fontFamily}`;
      const inset =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const glyph =
        parseFloat(style.getPropertyValue("--dinkster-space-12")) +
        parseFloat(style.gap);
      setInspection(
        candidates.filter((candidate) => {
          const width =
            option.clientWidth -
            inset -
            glyph *
              (Number(candidate.saved === true) +
                Number(
                  candidate.kind === "folder" || candidate.kind === "back",
                ));
          context.font = labelFont;
          const name = context.measureText(candidate.label).width;
          context.font = detailFont;
          return (
            Math.ceil(
              name +
                (candidate.suffix === undefined
                  ? 0
                  : context.measureText(` ${candidate.suffix}`).width),
            ) > width ||
            Math.ceil(context.measureText(candidate.detail ?? "").width) > width
          );
        }),
      );
    };
    queueMicrotask(measure);
    void document.fonts?.ready.then(measure);
    onCleanup(() => {
      disposed = true;
    });
  });
  const labels = createMemo(() => [
    ...new Set(
      inspection().map(
        (option) =>
          option.label +
          (option.suffix === undefined ? "" : ` ${option.suffix}`),
      ),
    ),
  ]);
  const details = createMemo(() => [
    ...new Set(
      inspection().flatMap((option) =>
        option.detail === undefined ? [] : [option.detail],
      ),
    ),
  ]);
  const side = createMemo(() => {
    const facts = [
      ...(defaultValue === undefined
        ? []
        : [
            {
              key: message("fieldSide.fieldDefault"),
              unbounded: true,
              value: (
                <CanvasListSideLink
                  focused={zone().kind === "default"}
                  disabled={props.commitPending()}
                  onClick={storeDefault}
                >
                  {formatWidgetValue(defaultValue, spec)}
                </CanvasListSideLink>
              ),
            },
          ]),
      ...(missing()
        ? [
            {
              key: message("fieldSide.fieldSaved"),
              value: multi
                ? formatWidgetValue(selectedValues(), spec)
                : String(stored),
              unbounded: true,
              transient: true,
            },
          ]
        : []),
      // Shown only while the highlighted option is cut short, so the side part
      // keeps no empty room; known names reserve the widest of them meanwhile.
      ...(cut() === undefined
        ? []
        : [
            {
              key: message("choiceList.highlighted"),
              value: cut()!.label,
              unbounded: true,
              ...(labels().includes(cut()!.label)
                ? { alternatives: labels() }
                : { transient: true }),
            },
          ]),
      ...(cut()?.detail === undefined
        ? []
        : [
            {
              key: message("choiceList.detail"),
              value: cut()!.detail,
              unbounded: true,
              ...(details().includes(cut()!.detail!)
                ? { alternatives: details() }
                : { transient: true }),
            },
          ]),
    ];
    const state = lookupState();
    const problem =
      props.commitError() ??
      (remote !== undefined &&
      (state?.kind === "loading" || state?.kind === "unavailable")
        ? host.app.engineOffReason(ed.tab, message)
        : undefined) ??
      (state?.kind === "unavailable" && !state.refreshing
        ? message(FAILURE_REASON[state.reason])
        : undefined) ??
      (missing() ? message("choiceList.kept") : undefined);
    // A field with nothing to say beside it has no side part.
    if (facts.length === 0 && problem === undefined && inRow.help === undefined)
      return undefined;
    return (
      <CanvasSidePart
        facts={facts}
        {...(problem === undefined ? {} : { problem })}
        {...(inRow.help === undefined ? {} : { help: inRow.help })}
      />
    );
  });

  const [sideSize, setSideSize] = createSignal({ width: 0, height: 0 });
  createEffect(() => {
    if (side() === undefined) setSideSize({ width: 0, height: 0 });
  });
  const [listSize, setListSize] = createSignal(0);
  const [headingSize, setHeadingSize] = createSignal(
    { width: 0, height: 0 },
    {
      equals: (a, b) => a.width === b.width && a.height === b.height,
    },
  );
  const [opening, setOpening] = createSignal<{
    layout: CanvasListLayout;
    heading: { width: number; height: number };
  }>();
  const placement = createMemo(() => {
    const row = rowPlacement(
      { ...inRow, rect: ed.rect },
      host.viewport(),
      bounds(),
      sideSize(),
    );
    const screen = canvasListBox(
      repeatPin === undefined ? row.screen : { ...row.screen, width: 0 },
      bounds(),
      opening()?.heading ?? headingSize(),
      Math.max(1, row.scale),
    );
    const layout = canvasListLayout(
      screen,
      bounds(),
      listSize(),
      sideSize(),
      row.scale,
      row.node,
      opening()?.layout,
    );
    return {
      ...row,
      screen: { ...screen, y: layout.rowTop },
      rowWidth: screen.width / Math.max(1, row.scale),
      ...layout,
      layout,
    };
  });
  createEffect(
    on(
      () => [ed.rect, host.viewport(), bounds()],
      () => {
        setOpening(undefined);
        // Resolve opening measurements before holding the list and its side in place.
        const frame = requestAnimationFrame(() =>
          setOpening({
            layout: untrack(placement).layout,
            heading: untrack(headingSize),
          }),
        );
        onCleanup(() => cancelAnimationFrame(frame));
      },
    ),
  );
  createEffect(() => {
    if (!authoring()) placeRow(frame, placement());
  });
  // The field cannot be used while a pick is stored; a refusal gives it back.
  let input: HTMLElement | undefined;
  createEffect((wasPending: boolean) => {
    const pending = props.commitPending();
    if (wasPending && !pending && live) queueMicrotask(() => input?.focus());
    return pending;
  }, false);

  return (
    <Show
      when={!authoring()}
      fallback={
        <ComboOptionsEditor
          {...props}
          options={options().map((option) => String(option.value))}
          onReturn={(values) => {
            if (values !== undefined)
              setAuthoredOptions(
                values.map((value) => ({ value, label: value })),
              );
            setQuery("");
            setFolder([]);
            setZone({ kind: "list" });
            setHighlight(savedIndex() ?? (count() > 0 ? 0 : undefined));
            inRow.handOff?.(false);
            setAuthoring(false);
          }}
        />
      }
    >
      <div
        ref={frame}
        class="widget-in-row-field"
        data-testid="widget-editor"
        data-editor-target={ed.target.kind}
        data-editor-mode={spec.widgetType}
        data-editor-surface="in-row-list"
        data-lookup={lookupState()?.kind ?? "static"}
      >
        <CanvasRowList
          filter={repeatPin === undefined}
          look={inRow.look}
          rowWidth={placement().rowWidth}
          rowScale={placement().rowScale}
          onHeadingSize={setHeadingSize}
          label={label}
          query={query()}
          onQuery={onQuery}
          onKeyDown={onKeyDown}
          inputRef={(element) => {
            input = element;
            element.setAttribute("aria-description", spec.widgetType);
            queueMicrotask(() => element.focus());
          }}
          inputLabel={label}
          listLabel={message("choiceList.options", { label })}
          savedLabel={message("fieldSide.fieldSaved")}
          earlierLabel={(count) => message("choiceList.earlier", { count })}
          moreLabel={(count) => message("choiceList.more", { count })}
          placeholder={
            multi
              ? formatWidgetValue(selectedValues(), spec) ||
                message("choiceList.filter")
              : message("choiceList.filter")
          }
          multiple={multi}
          options={shown}
          {...(highlight() === undefined || zone().kind !== "list"
            ? {}
            : { highlight: highlight()! - window().start })}
          onHighlight={(index) => {
            setZone({ kind: "list" });
            setHighlight(index + window().start);
          }}
          onPick={(index) => activate(index + window().start)}
          hiddenBefore={window().hiddenBefore}
          hiddenAfter={window().hiddenAfter}
          onPage={(direction) =>
            setHighlight(direction < 0 ? window().start - 1 : window().end)
          }
          {...(status() === undefined ? {} : { status: status()! })}
          {...(empty() === undefined ? {} : { empty: empty()! })}
          actions={actions()}
          {...(zone().kind === "action"
            ? { focusedAction: (zone() as { id: string }).id }
            : {})}
          frozen={props.commitPending()}
          zoomed={placement().rowScale > 1}
          place={placement().place}
          sideTop={placement().sideTop}
          sideHidden={placement().sideHidden === true}
          {...(placement().sideLeft === undefined
            ? {}
            : { sideLeft: placement().sideLeft! })}
          sideMaxWidth={placement().sideMaxWidth}
          sideFullWidth={mount || lookup !== undefined}
          {...(placement().sideMaxHeight === undefined
            ? {}
            : { sideMaxHeight: placement().sideMaxHeight! })}
          listPlace={placement().listPlace}
          {...(placement().listMaxHeight === undefined
            ? {}
            : { listMaxHeight: placement().listMaxHeight! })}
          onListSize={setListSize}
          onSideSize={setSideSize}
          {...(side() === undefined ? {} : { side: side() })}
        />
      </div>
    </Show>
  );
};
