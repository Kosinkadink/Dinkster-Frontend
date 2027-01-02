import {
  createDeferred,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
  onMount,
  type JSX,
} from "solid-js";
import {
  createSearchSession,
  decodeSearchHostAction,
  subgraphDefIdOf,
  type SearchGroup,
  type SearchHostAction,
  type SearchResult,
} from "@dinkster/core";
import Search from "lucide-solid/icons/search";
import type { LucideIcon } from "lucide-solid";
import AppWindow from "lucide-solid/icons/app-window";
import Download from "lucide-solid/icons/download";
import PanelTop from "lucide-solid/icons/panel-top";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import SquareTerminal from "lucide-solid/icons/square-terminal";
import Workflow from "lucide-solid/icons/workflow";
import {
  BlueprintIcon,
  SubgraphIcon,
  ProductSearch,
  ProductSearchNodePreview,
  ProductLoading,
  LOADING_DELAY_MS,
  LOADING_MINIMUM_MS,
  ProductWindowAction,
  productShortcutKeys as shortcutKeys,
  type ProductSearchGroup,
  type ProductSearchRow,
} from "@dinkster/ui";
import type { AppState } from "./app-state.js";
import {
  recordSearchRecent,
  runSearchAction,
  searchNodeSchema,
  searchRecents,
} from "./universal-search.js";
import { SchemaPreview } from "./SchemaPreview.js";
import { useSignal } from "./solid-adapter.js";
import { useAppMessage } from "./locale.js";

const RECENT_SHOWN = 5;

const KIND_ICONS: Readonly<Record<string, LucideIcon>> = {
  "core.nodes": PanelTop,
  "core.blueprints": BlueprintIcon,
  "core.commands": SquareTerminal,
  "core.settings": SlidersHorizontal,
  "core.workflows": Workflow,
  "core.tabs": AppWindow,
};

type RowRef = {
  readonly kind: "result";
  readonly group: SearchGroup;
  readonly item: SearchResult & { readonly placementLabel?: string };
};

const keyOf = (
  group: SearchGroup,
  item: SearchResult,
  place = "result",
): string => `${place}\u0000${group.id}\u0000${item.id}`;

export { productShortcutKeys as shortcutKeys } from "@dinkster/ui";

export function UniversalSearchTrigger(props: {
  readonly shortcut?: string | undefined;
  readonly open?: boolean;
  readonly disabled?: boolean;
  readonly onOpen: () => void;
}) {
  const message = useAppMessage();
  return (
    <ProductWindowAction
      label={message("command.search.open")}
      icon={Search}
      shortcut={props.shortcut ?? ""}
      data-testid="topbar-search"
      disabled={props.disabled}
      aria-haspopup="dialog"
      aria-expanded={props.open ?? false}
      onClick={props.onOpen}
    />
  );
}

export function UniversalSearch(props: { app: AppState }) {
  const message = useAppMessage();
  const catalog = useSignal(props.app.searchCatalog);
  const settingsChanged = useSignal(props.app.settings.changed);
  const activeTabId = useSignal(props.app.activeTabId);
  const backends = useSignal(props.app.backends);
  const backendsTick = useSignal(props.app.backendsTick);
  const backend = createMemo(() => {
    activeTabId();
    backends();
    backendsTick();
    return props.app.libraryBackend();
  });
  const principal = createMemo(() => {
    const owner = backend();
    return owner === undefined
      ? () => undefined
      : useSignal(owner.connection.principalGeneration);
  });
  const [query, setQuery] = createSignal("");
  const [kind, setKind] = createSignal("all");
  const [groups, setGroups] = createSignal<readonly SearchGroup[]>([]);
  const [current, setCurrent] = createSignal<string>();
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [activating, setActivating] = createSignal(false);
  let live = true;
  let searchRevision = 0;
  let groupOrder: readonly string[] = [];
  let initialPending: ReadonlySet<string> = new Set();
  let firstPublication = true;
  const unsubscribeOpen = props.app.searchOpen.subscribe(() => {
    searchRevision++;
  });
  const unsubscribeTab = props.app.activeTabId.subscribe(() => {
    searchRevision++;
  });
  let dialog!: HTMLDialogElement;
  const typed = () => query().trim() !== "";
  const ready = () =>
    groups().filter(
      (group) =>
        (group.status === "ready" || group.status === "error") &&
        group.results.length > 0,
    );
  const searching = () =>
    groups().find(
      (group) =>
        (group.status === "pending" || group.status === "loading") &&
        (kind() === "all" || group.id === kind()),
    );
  const session = createSearchSession({
    registry: props.app.searchRegistry,
    loading: { delayMs: LOADING_DELAY_MS, minimumMs: LOADING_MINIMUM_MS },
    context: () => {
      const tab = props.app.activeTab();
      return {
        ...(tab ? { activeTab: { id: tab.id, title: tab.title } } : {}),
        selection: {
          nodes: props.app.canvasBridge.get()?.selectedNodes() ?? [],
        },
      };
    },
    boost: (provider, item) => {
      if (provider.id === "core.nodes" && item.score !== 0) return 0;
      const index = searchRecents(props.app.settings).indexOf(
        `${provider.id}:${item.id}`,
      );
      return index < 0 ? 0 : Math.max(0.005, 0.05 - index * 0.005);
    },
    onReset: () => {
      groupOrder = [];
      initialPending = new Set();
      firstPublication = true;
    },
    onGroups: (next) => {
      // Complete initial answers keep priority; later groups only append.
      if (firstPublication) {
        initialPending = new Set(
          next
            .filter(
              (group) =>
                group.status === "pending" || group.status === "loading",
            )
            .map((group) => group.id),
        );
        groupOrder = next
          .filter((group) => !initialPending.has(group.id))
          .map((group) => group.id);
        firstPublication = false;
      }
      groupOrder = [
        ...groupOrder,
        ...next
          .filter(
            (group) =>
              !groupOrder.includes(group.id) &&
              (group.results.length > 0 || group.status === "error"),
          )
          .map((group) => group.id),
      ];
      const position = (id: string) => {
        const at = groupOrder.indexOf(id);
        return at < 0 ? groupOrder.length : at;
      };
      setGroups([...next].sort((a, b) => position(a.id) - position(b.id)));
    },
  });
  const executions = useSignal(props.app.store.executions);
  // Commands that can run now. A backend or run change can enable one while search is open.
  const runnableCommands = createMemo(() => {
    backendsTick();
    executions();
    return props.app.commands
      .list()
      .filter((command) => command.enabled?.() !== false)
      .map((command) => command.id)
      .join("\n");
  });
  createEffect(() => {
    backend();
    principal()();
    runnableCommands();
    searchRevision++;
    session.query(query());
  });
  // Only new text collapses sections; providers changing under the same text keep them.
  createEffect(() => {
    query();
    setExpanded(new Set<string>());
  });

  /** Every row drawn, in order, with what it stands for. */
  const layout = createMemo(
    (): {
      readonly groups: readonly {
        readonly group: SearchGroup | undefined;
        readonly id: string;
        readonly label: string;
        readonly rows: readonly (RowRef & { readonly key: string })[];
        readonly note?: JSX.Element;
      }[];
    } => {
      const chosen = kind();
      if (chosen === "all" && !typed()) {
        const recents = searchRecents(props.app.settings);
        const found = ready().flatMap((group) =>
          group.results.map((item) => ({
            group,
            item,
            at: recents.indexOf(`${group.id}:${item.id}`),
          })),
        );
        const recent = found
          .filter((entry) => entry.at >= 0)
          .sort((a, b) => a.at - b.at)
          .slice(0, RECENT_SHOWN);
        const tabs = ready().find((group) => group.id === "core.tabs");
        return {
          groups: [
            ...(recent.length === 0
              ? []
              : [
                  {
                    group: undefined,
                    id: "recent",
                    label: message("search.group.recent"),
                    rows: recent.map(({ group, item }) => ({
                      kind: "result" as const,
                      group,
                      item,
                      key: keyOf(group, item, "recent"),
                    })),
                  },
                ]),
            ...(tabs === undefined
              ? []
              : [
                  {
                    group: tabs,
                    id: tabs.id,
                    label: message("search.group.openTabs"),
                    rows: tabs.results.map((item) => ({
                      kind: "result" as const,
                      group: tabs,
                      item,
                      key: keyOf(tabs, item),
                    })),
                  },
                ]),
          ],
        };
      }
      return {
        groups: groups()
          .filter((group) => chosen === "all" || group.id === chosen)
          .flatMap<{
            readonly group: SearchGroup;
            readonly id: string;
            readonly label: string;
            readonly rows: readonly (RowRef & { readonly key: string })[];
            readonly note?: JSX.Element;
          }>((group) => {
            if (group.status === "pending" || group.status === "loading")
              return [];
            if (group.results.length === 0 && group.status !== "error")
              return [];
            return [
              {
                group,
                id: group.id,
                label: group.label,
                ...(group.status === "error"
                  ? {
                      note: message("search.unavailable", {
                        kind: group.label,
                      }),
                    }
                  : {}),
                rows: group.results.map((item) => ({
                  kind: "result" as const,
                  group,
                  item,
                  key: keyOf(group, item),
                })),
              },
            ];
          }),
      };
    },
  );
  const refs = createMemo(
    () =>
      new Map(
        layout().groups.flatMap((group) =>
          group.rows.map((row) => [row.key, row] as const),
        ),
      ),
  );
  const currentKey = createMemo(() => {
    const all = refs();
    const key = current();
    return key !== undefined && all.has(key) ? key : all.keys().next().value;
  });
  const currentRef = () => refs().get(currentKey() ?? "");
  const hostAction = (item: SearchResult): SearchHostAction | undefined =>
    item.action.kind === "host"
      ? decodeSearchHostAction(item.action)
      : undefined;
  /** A boolean setting a row can flip in place. */
  const switchSetting = (
    action: SearchHostAction | undefined,
  ): string | undefined => {
    if (action?.action !== "settings.open" || action.params.id === undefined)
      return undefined;
    const id = action.params.id;
    return props.app.settings
      .list()
      .some(
        (definition) => definition.id === id && definition.type === "boolean",
      )
      ? id
      : undefined;
  };
  const nodeLike = (item: SearchResult): boolean => {
    const action = hostAction(item)?.action;
    return (
      action === "node.armPlacement" ||
      action === "node.previewInstall" ||
      action === "blueprint.armPlacement"
    );
  };
  const row = (ref: RowRef & { readonly key: string }): ProductSearchRow => {
    const { group, item } = ref;
    const icon = group.id === "core.blueprints" && subgraphDefIdOf(item.id) !== undefined
      ? SubgraphIcon
      : KIND_ICONS[group.id];
    const action = hostAction(item);
    const setting = switchSetting(action);
    const base: ProductSearchRow = {
      key: ref.key,
      title: item.title,
      fuzzyTitle: group.id === "core.nodes",
      ...(group.id === "core.blueprints" && item.placementLabel !== undefined
        ? { detailNote: item.placementLabel }
        : {}),
      ...(icon === undefined ? {} : { icon }),
    };
    if (group.id === "core.commands")
      return {
        ...base,
        ...(item.detail === undefined
          ? {}
          : { keys: shortcutKeys(item.detail) }),
      };
    if (setting !== undefined) {
      return {
        ...base,
        ...(item.detail === undefined ? {} : { detail: item.detail }),
        toggle: {
          checked:
            (settingsChanged(), props.app.settings.get<boolean>(setting)),
          label: item.title,
          onChange: (next) => props.app.settings.set(setting, next),
        },
      };
    }
    return {
      ...base,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      ...(action?.action === "node.previewInstall"
        ? { detailIcon: Download }
        : {}),
    };
  };
  const productGroups = createMemo((): readonly ProductSearchGroup[] => {
    const result: ProductSearchGroup[] = layout().groups.map((group) => ({
      key: group.id,
      ...(group.label === "" ? {} : { label: group.label }),
      ...(group.group !== undefined && typed() && group.group.status === "ready"
        ? { count: group.group.results.length }
        : {}),
      rows: group.rows.map(row),
      ...(typed() && kind() === "all"
        ? {
            section: {
              expanded: expanded().has(group.id),
              label: message(
                expanded().has(group.id)
                  ? "search.showFewer"
                  : "search.showAll",
              ),
              onToggle: () =>
                setExpanded((previous) => {
                  const next = new Set(previous);
                  if (next.has(group.id)) next.delete(group.id);
                  else next.add(group.id);
                  return next;
                }),
            },
          }
        : {}),
      ...(group.note === undefined ? {} : { note: group.note }),
    }));
    const loading = groups().filter(
      (group) =>
        group.status === "loading" && (kind() === "all" || group.id === kind()),
    );
    if (loading.length > 0)
      result.push({
        key: "searching",
        rows: [],
        note: (
          <ProductLoading
            label={message("search.searching", {
              kind: loading
                .map((group) => group.label.toLocaleLowerCase())
                .join(", "),
            })}
          />
        ),
      });
    return result;
  });
  const kinds = () => [
    { id: "all", label: message("search.kind.all") },
    ...[...props.app.searchRegistry.list()]
      .filter((provider) => groupOrder.includes(provider.id))
      .filter(
        (provider) =>
          !initialPending.has(provider.id) ||
          groups().some(
            (group) => group.id === provider.id && group.results.length > 0,
          ),
      )
      .sort((a, b) => groupOrder.indexOf(a.id) - groupOrder.indexOf(b.id))
      .filter(
        (provider) =>
          !typed() ||
          kind() === provider.id ||
          groups().some(
            (group) =>
              group.id === provider.id &&
              (group.status !== "ready" || group.results.length > 0),
          ),
      )
      .map((provider) => {
        const group = groups().find(
          (candidate) => candidate.id === provider.id,
        );
        return {
          id: provider.id,
          label: provider.label,
          ...(typed() && group?.status === "ready"
            ? { count: group.results.length }
            : {}),
        };
      }),
  ];
  // Canvas previews yield to row selection and rapid keyboard/pointer movement.
  const previewRef = createDeferred(currentRef);
  const selectedPreset = createMemo(() => {
    const ref = previewRef();
    if (ref?.kind !== "result" || searchNodeSchema(props.app, ref.item.action) === undefined) return undefined;
    const action = hostAction(ref.item);
    if (action?.action !== "node.armPlacement") return undefined;
    return props.app.canvasBridge.get()?.presetEntries?.().find((entry) => entry.type === action.params.type);
  });
  const [presetPreview] = createResource(selectedPreset, async (entry) => ({
    type: entry.type, node: await props.app.canvasBridge.get()?.presetPreview?.(entry),
  }));
  const preview = createMemo(() => {
    const ref = previewRef();
    if (ref?.kind !== "result" || !nodeLike(ref.item)) return undefined;
    const item = ref.item;
    const schema = (catalog(), searchNodeSchema(props.app, item.action));
    const place = item.preview?.fields?.find(
      (field) => field.label === "Where",
    )?.value;
    const notInstalled = hostAction(item)?.action === "node.previewInstall";
    return (
      <ProductSearchNodePreview
        {...(schema === undefined
          ? {}
          : {
              drawing: (
                <SchemaPreview
                  schema={schema}
                  node={presetPreview()?.type === selectedPreset()?.type ? presetPreview()?.node : undefined}
                  widgets={props.app.widgetRegistryForTab(
                    props.app.activeTab(),
                  )}
                  maximize
                  subgraph={
                    hostAction(item)?.action === "blueprint.armPlacement"
                  }
                />
              ),
            })}
        title={item.preview?.title ?? item.title}
        {...(item.preview?.description === undefined
          ? {}
          : { description: item.preview.description })}
        {...(place === undefined ? {} : { place })}
        {...(notInstalled ? { flags: [message("search.notInstalled")] } : {})}
      />
    );
  });
  /** Opens over the top bar's search box, which it hides: at the box's top, centred on it, kept inside the window. */
  const placeOverTrigger = () => {
    const box = document
      .querySelector('[data-testid="topbar-search"]')
      ?.getBoundingClientRect();
    const panel = dialog.querySelector<HTMLElement>(".search-dialog");
    if (box === undefined || panel === null) return;
    const room = Math.max(0, (window.innerWidth - panel.offsetWidth) / 2 - 16);
    dialog.style.setProperty("--search-top", `${box.top}px`);
    dialog.style.setProperty(
      "--search-shift",
      `${Math.min(room, Math.max(-room, box.left + box.width / 2 - window.innerWidth / 2))}px`,
    );
  };
  onMount(() => {
    dialog.showModal();
    placeOverTrigger();
    window.addEventListener("resize", placeOverTrigger);
  });
  onCleanup(() => {
    live = false;
    window.removeEventListener("resize", placeOverTrigger);
    unsubscribeOpen();
    unsubscribeTab();
    session.dispose();
    dialog.close();
  });
  const activate = async (key: string): Promise<void> => {
    if (activating()) return;
    const ref = refs().get(key);
    if (ref === undefined) return;
    const setting = switchSetting(hostAction(ref.item));
    if (setting !== undefined) {
      props.app.settings.set(
        setting,
        !props.app.settings.get<boolean>(setting),
      );
      recordSearchRecent(props.app.settings, `${ref.group.id}:${ref.item.id}`);
      return;
    }
    const action =
      ref.item.action.kind === "host"
        ? decodeSearchHostAction(ref.item.action)
        : ref.item.action;
    if (action === undefined) return;
    const recentKey = `${ref.group.id}:${ref.item.id}`;
    const opensModal =
      action.kind === "host" &&
      (action.action === "settings.open" ||
        action.action === "command.run" ||
        action.action === "node.previewInstall");
    if (opensModal) {
      const command =
        action.action === "command.run"
          ? props.app.commands.get(action.params.id)
          : undefined;
      if (
        action.action === "command.run" &&
        (!command || command.enabled?.() === false)
      )
        return;
      recordSearchRecent(props.app.settings, recentKey);
      // Unmount/close this native dialog first so it restores focus to the
      // persistent search trigger. The next modal then records that trigger
      // as its own restoration target instead of this disappearing input.
      props.app.searchOpen.set(false);
      queueMicrotask(() => runSearchAction(props.app, action));
      return;
    }
    const tab = props.app.activeTab();
    const revision = searchRevision;
    setActivating(true);
    try {
      const outcome = runSearchAction(props.app, action);
      const accepted = typeof outcome === "boolean" ? outcome : await outcome;
      if (
        !accepted ||
        !live ||
        (action.kind === "command" &&
          (!props.app.searchOpen.get() ||
            props.app.activeTab() !== tab ||
            searchRevision !== revision))
      )
        return;
      recordSearchRecent(props.app.settings, recentKey);
      props.app.searchOpen.set(false);
    } finally {
      if (live) setActivating(false);
    }
  };
  const status = (): string => {
    const ref = currentRef();
    const count = ready().reduce((sum, group) => sum + group.results.length, 0);
    const failed = groups().find(
      (group) =>
        group.status === "error" && (kind() === "all" || group.id === kind()),
    );
    if (ref === undefined)
      return searching()
        ? message("search.searching", {
            kind: searching()!.label.toLocaleLowerCase(),
          })
        : failed
          ? message("search.unavailable", { kind: failed.label })
          : typed()
            ? message("search.empty.detail", { query: query() })
            : message("search.empty.nothing");
    return `${count} results. ${ref.item.title}.`;
  };
  return (
    <dialog
      ref={dialog}
      class="search-dialog-host"
      aria-modal="true"
      aria-label={message("command.search.open")}
      aria-busy={activating()}
      onClose={() => props.app.searchOpen.set(false)}
      onCancel={() => props.app.searchOpen.set(false)}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          props.app.searchOpen.set(false);
        }
      }}
    >
      <div class="search-dialog" data-testid="universal-search">
        <ProductSearch
          label={message("command.search.open")}
          placeholder={message("command.search.open")}
          query={query()}
          onClose={() => props.app.searchOpen.set(false)}
          onQuery={(text) => {
            if (
              props.app.searchRegistry
                .list()
                .some((provider) => provider.prefix === text.charAt(0))
            )
              setKind("all");
            setQuery(text);
            setCurrent(undefined);
          }}
          kinds={kinds()}
          kind={kind()}
          onKind={(id) => {
            setKind(id);
            setCurrent(undefined);
          }}
          groups={productGroups()}
          {...(currentKey() === undefined ? {} : { current: currentKey()! })}
          onCurrent={setCurrent}
          onActivate={(key) => {
            void activate(key);
          }}
          {...(searching() ||
          groups().some(
            (group) =>
              group.status === "error" &&
              (kind() === "all" || group.id === kind()),
          )
            ? {}
            : {
                empty: typed()
                  ? {
                      title: message("search.empty.title"),
                      detail:
                        kind() === "all"
                          ? message("search.empty.detail", { query: query() })
                          : message("search.empty.kind", {
                              kind:
                                kinds()
                                  .find((entry) => entry.id === kind())
                                  ?.label.toLocaleLowerCase() ?? "",
                              query: query(),
                            }),
                    }
                  : { title: message("search.empty.nothing") },
              })}
          preview={preview()}
          previewPlace="floating"
          status={status()}
          autofocus
          testId="universal-search-surface"
          inputRef={(element) => {
            element.dataset["testid"] = "universal-search-input";
          }}
        />
      </div>
    </dialog>
  );
}
