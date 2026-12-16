import Library from "lucide-solid/icons/library";
import type { PanelDescriptor } from "./panels.js";
import { DINKSTER, COMFY_UI, SPACED_DASH } from "@dinkster/core/display-tokens";
import {
  createEffect,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
  type JSX,
} from "solid-js";
import type { ConnectionStatus } from "@dinkster/client";
import type {
  CollectionEntry,
  CollectionSource,
  MessageParams,
} from "@dinkster/core";
import {
  copyText,
  declaredButtonIcon,
  ProductCopyButton,
  ProductSegmented,
  ProductScrollbar,
} from "@dinkster/ui";
import {
  CollectionPanel,
  type CollectionPanelState,
} from "./CollectionPanel.js";
import { CollectionImage } from "./CollectionImage.js";
import { initialsOf } from "./collections.js";
import { useAppMessage } from "./locale.js";
import {
  BlueprintIcon,
  ProductButton,
  ProductConfirmationDialog,
  ProductIcon,
  ProductList,
  ProductListRow,
  ProductTextInput,
} from "@dinkster/ui";
import { ProductEmptyState } from "./ProductSurfaces.js";
import { ProductMenu } from "@dinkster/ui";
import Download from "lucide-solid/icons/download";
import Package from "lucide-solid/icons/package";
import Ellipsis from "lucide-solid/icons/ellipsis";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import Workflow from "lucide-solid/icons/workflow";
import Trash2 from "lucide-solid/icons/trash-2";
import { AssetRow } from "./asset-browser/asset-tiles.js";
import { isDinksterPack } from "./pack-display.js";

const DIRECT_LIBRARY_SOURCES = new Set(["packs", "workflows", "blueprints"]);
const ACTIVITY_SOURCES = new Set(["history", "runs"]);
type LibraryMessage = (key: string, params?: MessageParams) => string;

interface LibraryBackendContext {
  readonly label: string;
  readonly protocol: "dinkster" | "v1";
  readonly status: ConnectionStatus;
}

export interface LibraryPanelProps {
  readonly sources: readonly CollectionSource[];
  readonly initialSourceId?: string | undefined;
  readonly onSourceChange?: (id: string) => void;
  readonly blueprintsFocus?: object | undefined;
  readonly onImportBlueprints?: (() => void) | undefined;
  readonly onImportWorkflows?: (() => void) | undefined;
  readonly backend: () => LibraryBackendContext;
  readonly refreshTick?: () => number;
  readonly catalogRecovery?: JSX.Element;
  readonly onActivate?: (sourceId: string, entry: CollectionEntry) => void;
  /** Entry actions; a blueprint's rename carries the new name as `value`. */
  readonly onAction?: (
    sourceId: string,
    entry: CollectionEntry,
    actionId: string,
    value?: string,
  ) => void | boolean | Promise<boolean | void>;
  readonly sourceActions?: readonly {
    sourceId: string;
    id: string;
    label: string;
  }[];
  readonly onSourceAction?: (
    sourceId: string,
    actionId: string,
    owner?: string,
  ) => void;
}

/** The Library's tabs, in one row; a dropdown when the row does not fit. */
function LibrarySourceTabs(props: {
  readonly sources: readonly Pick<CollectionSource, "id" | "label">[];
  readonly selectedId: () => string;
  readonly select: (id: string) => void;
  readonly message: LibraryMessage;
}) {
  return (
    <Show when={props.sources.length > 1}>
      <div class="library-source-tabs" data-testid="library-source-tabs">
        <ProductSegmented
          label={props.message("library.source.collection")}
          value={props.selectedId()}
          overflow="select"
          options={props.sources.map((source) => ({
            value: source.id,
            label: source.label,
          }))}
          onChange={props.select}
        />
      </div>
    </Show>
  );
}

/** The picture on an item's row: its icon, or a pack's own picture. */
function LibraryRowPicture(props: {
  readonly sourceId: string;
  readonly entry: CollectionEntry;
}) {
  return (
    <Switch fallback={<ProductIcon icon={Workflow} />}>
      <Match when={props.sourceId === "blueprints"}>
        <ProductIcon icon={BlueprintIcon} />
      </Match>
      <Match
        when={props.sourceId === "packs" && isDinksterPack(props.entry.id)}
      >
        <ProductIcon icon={Package} />
      </Match>
      <Match when={props.sourceId === "packs"}>
        <CollectionImage
          entry={props.entry}
          class="collection-thumb"
          alt=""
          fallback={
            <span class="collection-initials" aria-hidden="true">
              {props.entry.title.charAt(0).toUpperCase()}
            </span>
          }
        />
      </Match>
    </Switch>
  );
}

function LibraryDetailRail(props: {
  readonly entry: CollectionEntry | undefined;
  readonly sourceId: string;
  readonly message: LibraryMessage;
  readonly onAction?: (
    sourceId: string,
    entry: CollectionEntry,
    actionId: string,
  ) => unknown;
}) {
  const [armedDelete, setArmedDelete] = createSignal(false);
  let rail: HTMLElement | undefined;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    if (armTimer !== undefined) clearTimeout(armTimer);
  });
  createEffect(() => {
    const selection = `${props.sourceId}:${props.entry?.id ?? ""}`;
    if (armTimer !== undefined) clearTimeout(armTimer);
    armTimer = undefined;
    setArmedDelete(false);
    queueMicrotask(() => {
      if (
        `${props.sourceId}:${props.entry?.id ?? ""}` === selection &&
        rail !== undefined
      )
        rail.scrollTop = 0;
    });
  });
  const runAction = (entry: CollectionEntry, actionId: string): unknown => {
    if (actionId === "delete" && !armedDelete()) {
      setArmedDelete(true);
      if (armTimer !== undefined) clearTimeout(armTimer);
      armTimer = setTimeout(() => setArmedDelete(false), 4000);
      return;
    }
    if (armTimer !== undefined) clearTimeout(armTimer);
    armTimer = undefined;
    setArmedDelete(false);
    return props.onAction?.(props.sourceId, entry, actionId);
  };
  return (
    <>
      <aside
        class="library-detail-rail"
        data-testid="library-detail-rail"
        data-selected={props.entry !== undefined}
        aria-label={props.message("library.detail.selected")}
        ref={(element) => {
          rail = element;
        }}
      >
        <Show
          when={props.entry}
          keyed
          fallback={
            <ProductEmptyState
              title={props.message("library.detail.empty.title")}
            />
          }
        >
          {(entry) => (
            <>
              <header class="library-detail-header">
                <Show
                  when={props.sourceId !== "packs" || !isDinksterPack(entry.id)}
                >
                  <span class="library-detail-initials" aria-hidden="true">
                    <Show
                      when={props.sourceId === "blueprints"}
                      fallback={
                        props.sourceId === "packs"
                          ? entry.title.charAt(0).toUpperCase()
                          : initialsOf(entry.title)
                      }
                    >
                      <ProductIcon icon={BlueprintIcon} />
                    </Show>
                  </span>
                </Show>
                <span>
                  <strong>{entry.title}</strong>
                  <Show when={entry.subtitle}>
                    {(subtitle) => <small>{subtitle()}</small>}
                  </Show>
                </span>
                <Show when={entry.diagnostics}>
                  {(diagnostics) => (
                    <ProductMenu
                      icon={Ellipsis}
                      iconOnly
                      fill="quiet"
                      label={props.message("library.detail.actions")}
                      items={[
                        {
                          label: props.message("library.detail.copy"),
                          copy: true,
                          onSelect: () => copyText(diagnostics()),
                        },
                      ]}
                    />
                  )}
                </Show>
              </header>
              <Show when={entry.description}>
                {(description) => <p>{description()}</p>}
              </Show>
              <Show when={(entry.badges ?? []).length > 0}>
                <div
                  class="library-detail-badges"
                  aria-label={props.message("library.detail.attributes")}
                >
                  <For each={entry.badges}>
                    {(badge) => <span>{badge}</span>}
                  </For>
                </div>
              </Show>
              <Show when={(entry.details ?? []).length > 0}>
                <dl class="library-detail-facts">
                  <For each={entry.details}>
                    {(detail) => (
                      <>
                        <dt aria-description={detail.title}>{detail.label}</dt>
                        <dd aria-description={detail.title}>{detail.text}</dd>
                      </>
                    )}
                  </For>
                </dl>
              </Show>
              <Show when={(entry.actions ?? []).length > 0}>
                <div class="library-detail-actions">
                  <For each={entry.actions}>
                    {(action) =>
                      action.id === "copy-link" ? (
                        <ProductCopyButton
                          fill="outline"
                          label={action.label}
                          data-testid="library-detail-action"
                          data-action={action.id}
                          copy={async () => {
                            await runAction(entry, action.id);
                          }}
                        />
                      ) : props.sourceId === "blueprints" ? (
                        <ProductButton
                          icon={declaredButtonIcon(action.icon)}
                          data-testid="library-detail-action"
                          data-action={action.id}
                          {...(action.id === "remove"
                            ? { intent: "remove" as const }
                            : {})}
                          onClick={() => runAction(entry, action.id)}
                        >
                          {action.label}
                        </ProductButton>
                      ) : (
                        <ProductButton
                          data-testid="library-detail-action"
                          data-action={action.id}
                          intent={action.id === "delete" ? "remove" : "add"}
                          aria-pressed={
                            action.id === "delete" ? armedDelete() : undefined
                          }
                          onClick={() => runAction(entry, action.id)}
                        >
                          <Show when={declaredButtonIcon(action.icon)}>
                            {(icon) => <ProductIcon icon={icon()} />}
                          </Show>
                          {action.id === "delete" && armedDelete()
                            ? props.message("library.action.confirmDelete")
                            : action.label}
                        </ProductButton>
                      )
                    }
                  </For>
                </div>
              </Show>
            </>
          )}
        </Show>
      </aside>
      <ProductScrollbar />
    </>
  );
}

function DirectLibraryState(props: {
  readonly state: CollectionPanelState;
  readonly backend: LibraryBackendContext;
  readonly message: LibraryMessage;
  readonly onImportBlueprints?: (() => void) | undefined;
  readonly onImportWorkflows?: (() => void) | undefined;
}) {
  const source = () => props.state.sourceLabel.toLocaleLowerCase();
  if (props.state.kind === "loading") {
    return (
      <ProductEmptyState
        tone="loading"
        title={props.message("library.state.loading.title", {
          source: source(),
        })}
      />
    );
  }
  if (props.state.kind === "no-match") {
    return (
      <ProductEmptyState
        title={props.message("library.state.noMatch.title", {
          source: source(),
        })}
      />
    );
  }
  if (props.state.kind === "no-compatible") {
    return (
      <ProductEmptyState
        title={props.message("library.state.noCompatible.title")}
      />
    );
  }
  if (props.state.sourceLabel === "Packs") {
    return (
      <ProductEmptyState title={props.message("library.state.noPacks.title")} />
    );
  }
  if (props.state.sourceLabel === "Blueprints") {
    return (
      <ProductEmptyState
        title={props.message("library.state.noBlueprints.title")}
        action={
          props.onImportBlueprints ? (
            <ProductButton
              density="panel"
              icon={BlueprintIcon}
              onClick={props.onImportBlueprints}
            >
              {props.message("projectImport.open")}
            </ProductButton>
          ) : undefined
        }
      />
    );
  }
  if (props.backend.protocol === "v1") {
    return (
      <ProductEmptyState
        title={props.message("library.state.savedWorkflowsUnavailable.title")}
      />
    );
  }
  return (
    <ProductEmptyState
      title={props.message("library.state.noSavedWorkflows.title")}
      action={
        props.onImportWorkflows ? (
          <ProductButton
            density="panel"
            icon={Workflow}
            onClick={props.onImportWorkflows}
          >
            {props.message("projectImport.open")}
          </ProductButton>
        ) : undefined
      }
    />
  );
}

function ActivityState(props: {
  readonly state: CollectionPanelState;
  readonly backend: LibraryBackendContext;
  readonly message: LibraryMessage;
}) {
  const durable = props.state.sourceLabel === "Runs";
  const noun = () =>
    props.message(
      durable
        ? "library.activity.durableRuns"
        : "library.activity.localSnapshots",
    );
  if (props.state.kind === "loading") {
    return (
      <ProductEmptyState
        tone="loading"
        title={props.message("library.state.loading.title", { source: noun() })}
      />
    );
  }
  if (props.state.kind === "no-match") {
    return (
      <ProductEmptyState
        title={props.message("library.state.noMatch.title", { source: noun() })}
      />
    );
  }
  if (durable && props.backend.protocol === "v1") {
    return (
      <ProductEmptyState
        title={props.message("library.state.durableRunsUnavailable.title")}
      />
    );
  }
  return (
    <ProductEmptyState
      title={props.message("library.state.none.title", { source: noun() })}
    />
  );
}

function inheritedState(state: CollectionPanelState, message: LibraryMessage) {
  return (
    <ProductEmptyState
      tone={state.kind === "loading" ? "loading" : "empty"}
      title={
        state.kind === "loading"
          ? message("library.inherited.loading")
          : state.kind === "no-match"
            ? message("library.inherited.noMatches")
            : state.kind === "no-compatible"
              ? message("library.inherited.noCompatible")
              : message("library.inherited.empty")
      }
    />
  );
}

export function LibraryPanel(props: LibraryPanelProps) {
  const message = useAppMessage();
  const [sourceId, setSourceId] = createSignal(
    props.initialSourceId ?? props.sources[0]?.id ?? "",
  );
  createEffect(() => props.onSourceChange?.(sourceId()));
  let selectCollection: (id: string) => void = () => {};
  // A saved blueprint is renamed in its own row and removed through a
  // confirmation; both reach the host as ordinary entry actions.
  const [renamingId, setRenamingId] = createSignal<string>();
  const [removing, setRemoving] = createSignal<CollectionEntry>();
  const [removalPending, setRemovalPending] = createSignal(false);
  const [removalError, setRemovalError] = createSignal<string>();
  const cancelRemoval = (): void => {
    if (!removalPending()) setRemoving(undefined);
  };
  const confirmRemoval = async (): Promise<void> => {
    const entry = removing();
    if (entry === undefined || removalPending()) return;
    setRemovalPending(true);
    setRemovalError(undefined);
    try {
      const removed = await props.onAction?.("blueprints", entry, "remove");
      if (removed === false)
        setRemovalError(
          message("library.blueprint.remove.failed", { name: entry.title }),
        );
      else setRemoving(undefined);
    } catch {
      setRemovalError(
        message("library.blueprint.remove.failed", { name: entry.title }),
      );
    } finally {
      setRemovalPending(false);
    }
  };
  const entryAction = (
    actionSourceId: string,
    entry: CollectionEntry,
    actionId: string,
  ): unknown => {
    if (actionSourceId === "blueprints" && actionId === "rename")
      return void setRenamingId(entry.id);
    if (actionSourceId === "blueprints" && actionId === "remove") {
      if (removalPending()) return;
      setRemovalError(undefined);
      setRemoving(entry);
      return;
    }
    return props.onAction?.(actionSourceId, entry, actionId);
  };
  const titleEditor = (entry: CollectionEntry) => {
    if (sourceId() !== "blueprints" || renamingId() !== entry.id)
      return undefined;
    const finish = (input: HTMLInputElement, keep: boolean): void => {
      setRenamingId(undefined);
      const name = input.value.trim();
      if (keep && name !== "" && name !== entry.title)
        props.onAction?.("blueprints", entry, "rename", name);
    };
    return (
      <ProductTextInput
        data-testid="library-rename-input"
        value={entry.title}
        aria-label={message("library.blueprint.rename", { name: entry.title })}
        ref={(input) =>
          queueMicrotask(() => {
            input.focus();
            input.select();
          })
        }
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") finish(event.currentTarget, true);
          if (event.key === "Escape") finish(event.currentTarget, false);
        }}
        onBlur={(event) => {
          if (renamingId() === entry.id) finish(event.currentTarget, false);
        }}
      />
    );
  };
  createEffect(() => {
    if (!props.sources.some((source) => source.id === sourceId())) {
      setSourceId(props.sources[0]?.id ?? "");
    }
  });
  createEffect(() => {
    if (props.blueprintsFocus === undefined) return;
    untrack(() => selectSource("blueprints", selectCollection));
  });
  const sourceLabel = () =>
    props.sources.find((source) => source.id === sourceId())?.label ??
    "library";
  const directSource = () => DIRECT_LIBRARY_SOURCES.has(sourceId());
  const activitySource = () => ACTIVITY_SOURCES.has(sourceId());
  const selectSource = (id: string, select: (id: string) => void): void => {
    setSourceId(id);
    select(id);
  };
  return (
    <div
      class="library-panel"
      data-testid="library-overlay"
      data-source={sourceId()}
    >
      <div class="library-backend-context" data-status={props.backend().status}>
        <span>{message("library.backend")}</span>
        <strong>{props.backend().label}</strong>
        <span role="status">
          {props.backend().protocol === "dinkster" ? DINKSTER : COMFY_UI}{SPACED_DASH}
          {props.backend().status}
        </span>
      </div>
      <div class="library-collection-body">
        <CollectionPanel
          sources={props.sources}
          initialSourceId={sourceId()}
          navigation={({ selectedId, select }) => {
            selectCollection = select;
            return (
              <LibrarySourceTabs
                sources={props.sources}
                selectedId={selectedId}
                select={(id) => selectSource(id, select)}
                message={message}
              />
            );
          }}
          toolbarActions={(id) => {
            const onImport =
              id === "blueprints"
                ? props.onImportBlueprints
                : id === "workflows"
                  ? props.onImportWorkflows
                  : undefined;
            return onImport ? (
              <ProductMenu
                label={message("assets.options")}
                icon={SlidersHorizontal}
                iconOnly
                align="end"
                items={[
                  {
                    label: message("projectImport.open"),
                    icon: Download,
                    onSelect: onImport,
                  },
                ]}
              />
            ) : undefined;
          }}
          listOnly
          hideCount
          pagination="scroll"
          virtualize
          groupPacks={sourceId() === "packs"}
          pageSize={sourceId() === "packs" ? Number.MAX_SAFE_INTEGER : 24}
          searchLabel={message("library.search", {
            source: sourceLabel().toLocaleLowerCase(),
          })}
          searchPlaceholder={message("library.search", {
            source: sourceLabel().toLocaleLowerCase(),
          })}
          renderState={(state) =>
            sourceId() === "packs" && props.catalogRecovery !== undefined ? (
              props.catalogRecovery
            ) : directSource() ? (
              <DirectLibraryState
                state={state}
                backend={props.backend()}
                message={message}
                onImportBlueprints={props.onImportBlueprints}
                onImportWorkflows={props.onImportWorkflows}
              />
            ) : activitySource() ? (
              <ActivityState
                state={state}
                backend={props.backend()}
                message={message}
              />
            ) : (
              inheritedState(state, message)
            )
          }
          detailRail={(entry) =>
            directSource() || activitySource() ? (
              <LibraryDetailRail
                entry={entry}
                sourceId={sourceId()}
                message={message}
                onAction={entryAction}
              />
            ) : undefined
          }
          {...(props.refreshTick ? { refreshTick: props.refreshTick } : {})}
          {...(props.onActivate ? { onActivate: props.onActivate } : {})}
          onAction={entryAction}
          entryContent={(entry, _selected, scope) => (
            <AssetRow
              entry={entry()}
              assetUrl={(digest) => digest}
              picture={
                <LibraryRowPicture
                  sourceId={scope.sourceId()}
                  entry={entry()}
                />
              }
              facts={entry().subtitle ?? ""}
              name={
                titleEditor(entry()) ?? (
                  <span
                    class="asset-row-name library-row-name"
                    data-tooltip-label={entry().title}
                    data-tooltip-visible-label
                  >
                    {entry().title}
                  </span>
                )
              }
            />
          )}
          {...(props.sourceActions
            ? { sourceActions: props.sourceActions }
            : {})}
          {...(props.onSourceAction
            ? { onSourceAction: props.onSourceAction }
            : {})}
        />
      </div>
      <Show when={removing()}>
        {(entry) => (
          <ProductConfirmationDialog
            title={message("library.blueprint.remove.title", {
              name: entry().title,
            })}
            consequence={message("library.blueprint.remove.consequence")}
            actionIcon={Trash2}
            actionLabel={message("library.blueprint.remove.confirm")}
            intent="remove"
            pending={removalPending()}
            error={removalError()}
            onCancel={cancelRemoval}
            onConfirm={() => {
              void confirmRemoval();
            }}
          >
            <ProductList label={entry().title} variant="grouped">
              <ProductListRow
                title={entry().title}
                description={entry().subtitle}
                leading={<ProductIcon icon={BlueprintIcon} />}
              />
            </ProductList>
          </ProductConfirmationDialog>
        )}
      </Show>
    </div>
  );
}

export function libraryPanel(context: {
  message: (key: string) => string;
  component: PanelDescriptor["component"];
}): PanelDescriptor {
  return {
    id: "library",
    get title() {
      return context.message("shell.panel.library.title");
    },
    icon: Library,
    get description() {
      return context.message("shell.panel.library.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.library.ariaLabel");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 10,
    toggleTestId: "library-toggle",
    component: context.component,
  };
}
