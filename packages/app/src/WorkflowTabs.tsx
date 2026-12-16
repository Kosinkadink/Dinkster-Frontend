import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  Show,
  type JSX,
} from "solid-js";
import { Portal } from "solid-js/web";
import { placeFloatingSurface } from "@dinkster/core/floating-surface";
import type {
  MenuActionItem,
  MenuSubmenuItem,
  PreviewMode,
  ResolvedMenuGroup,
} from "@dinkster/core";
import {
  createProductMenuPresence,
  ProductMenu,
  ProductRefusal,
  ProductRunIcon,
  scrollTabRow,
  type ProductMenuItem,
} from "@dinkster/ui";
import Workflow from "lucide-solid/icons/workflow";
import Snowflake from "lucide-solid/icons/snowflake";
import PanelsTopLeft from "lucide-solid/icons/panels-top-left";
import Spline from "lucide-solid/icons/spline";
import Code from "lucide-solid/icons/code";
import File from "lucide-solid/icons/file";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import { ProductCascadingMenu } from "@dinkster/ui";
import { menuFlat } from "./menu-target.js";
import { Icon } from "./Icon.js";
import { ProductTextInput } from "./ProductControls.js";
import { useAppMessage } from "./locale.js";

export interface WorkflowTabItem {
  readonly id: string;
  readonly title: string;
  readonly editorKind?: string;
  readonly icon?: Parameters<typeof ProductRunIcon>[0]["icon"];
}

export type TabRunState = "idle" | "queued" | "running" | "finished" | "failed";

export const workflowTabIcon = (tab: WorkflowTabItem, frozen: boolean) => {
  if (frozen) return Snowflake;
  if (tab.icon) return tab.icon;
  switch (tab.editorKind) {
    case undefined:
    case "graph":
      return Workflow;
    case "app":
      return PanelsTopLeft;
    case "curve":
      return Spline;
    case "glsl":
      return Code;
    default:
      return File;
  }
};

export interface WorkflowTabsProps<T extends WorkflowTabItem> {
  readonly tabs: readonly T[];
  readonly activeId: string;
  /** Accessible name for a mixed strip of workflows and pages. */
  readonly label?: string;
  readonly draggedId?: string | undefined;
  readonly insertionIndex?: number | undefined;
  readonly dropIndex?: number | undefined;
  readonly runState?: ((tab: T) => TabRunState) | undefined;
  readonly isDirty: (tab: T) => boolean;
  /** A run snapshot: its own icon and state, and it queues nowhere. */
  readonly isFrozen: (tab: T) => boolean;
  /** No edits, such as a snapshot or a shared tab the user may only view; defaults to isFrozen. */
  readonly isReadOnly?: ((tab: T) => boolean) | undefined;
  /** The tab's tooltip when it says more than the title, such as a frozen run's job id and state. */
  readonly tooltip?: ((tab: T) => string | undefined) | undefined;
  readonly isShared: (tab: T) => boolean;
  readonly renderLeading?: (tab: T) => JSX.Element;
  readonly setRoot: (root: HTMLElement) => void;
  readonly onActivate: (event: MouseEvent, tab: T) => void;
  readonly onClose: (tab: T) => void;
  readonly onRename?:
    | ((tab: T, title: string) => void | string | Promise<void | string>)
    | undefined;
  readonly renameProblem?: ((tab: T) => string | undefined) | undefined;
  readonly clearRenameProblem?: ((tab: T) => void) | undefined;
  readonly canRename?: ((tab: T) => boolean) | undefined;
  readonly renameName?: ((tab: T) => string | undefined) | undefined;
  /** Whether this tab's name field should open for a Save As name. */
  readonly saveAsRequested?: ((tab: T) => boolean) | undefined;
  readonly clearSaveAsRequest?: (() => void) | undefined;
  /** Save the tab under a new name; returns the problem to show in the field. */
  readonly onSaveAs?:
    | ((tab: T, title: string) => Promise<string | undefined>)
    | undefined;
  readonly onDuplicate?: ((tab: T) => void) | undefined;
  readonly onCloseOthers?: ((tab: T) => void) | undefined;
  readonly targets?:
    | readonly { readonly id: string; readonly label: string }[]
    | undefined;
  readonly targetId?: ((tab: T) => string) | undefined;
  readonly onSetTarget?: ((tab: T, id: string) => void) | undefined;
  readonly onPointerDown: (event: PointerEvent, tab: T) => void;
  readonly onNew: () => void;
  readonly newItems?:
    | readonly (ProductMenuItem & { readonly visible: boolean })[]
    | undefined;
  readonly canShare: (tab: T) => boolean;
  readonly onShare: (tab: T) => void;
  readonly onPopOut?: ((tab: T) => void) | undefined;
  readonly showNew?: boolean | undefined;
  /** DOM id of the editor panel this strip controls (aria-controls). */
  readonly panelId?: string | undefined;
  /** Split the tab into a new group beside/below its current group. */
  readonly onSplitRight?: ((tab: T) => void) | undefined;
  readonly onSplitDown?: ((tab: T) => void) | undefined;
  /** Whether a split of this tab would be accepted (depth, single tab). */
  readonly canSplit?: ((tab: T) => boolean) | undefined;
  /** Merge this strip's group into its neighbor; absent when sole group. */
  readonly onUnsplit?: (() => void) | undefined;
  /** Workflow-wide live-preview override (undefined = inherit the global setting). */
  readonly previews?: ((tab: T) => PreviewMode | undefined) | undefined;
  /** Set (or clear, with null) the workflow-wide live-preview override. */
  readonly onSetPreviews?:
    | ((tab: T, mode: PreviewMode | null) => void)
    | undefined;
  readonly imageStorageFloat16?: ((tab: T) => boolean) | undefined;
  readonly onSetImageStorageFloat16?:
    | ((tab: T, enabled: boolean) => void)
    | undefined;
}

const WORKFLOW_PREVIEW_MODES: readonly (PreviewMode | null)[] = [
  null,
  "off",
  "cheap",
  "quality",
  "auto",
];

export const workflowTabDomId = (id: string): string =>
  `workflow-tab-${encodeURIComponent(id)}`;

export function WorkflowTabs<T extends WorkflowTabItem>(
  props: WorkflowTabsProps<T>,
) {
  const message = useAppMessage();
  const newItems = () => props.newItems?.filter((item) => item.visible) ?? [];
  const [menu, setMenu] = createSignal<{
    readonly tab: T;
    readonly x: number;
    readonly y: number;
  }>();
  const menuPresence = createProductMenuPresence(menu);
  const [renaming, setRenaming] = createSignal<string>();
  const [renameValue, setRenameValue] = createSignal("");
  const [renameError, setRenameError] = createSignal<string>();
  const [renamePending, setRenamePending] = createSignal(false);
  const [savingAs, setSavingAs] = createSignal(false);
  let renameInput: HTMLInputElement | undefined;
  const documentTab = (tab: T): boolean =>
    tab.editorKind === undefined ||
    tab.editorKind === "graph" ||
    tab.editorKind === "app";
  const isReadOnly = (tab: T): boolean =>
    (props.isReadOnly ?? props.isFrozen)(tab);
  const canRename = (tab: T): boolean =>
    (props.canRename?.(tab) ?? documentTab(tab)) &&
    !isReadOnly(tab) &&
    props.onRename !== undefined;
  const startRename = (tab: T): void => {
    if (!canRename(tab)) return;
    setRenameError(undefined);
    setSavingAs(false);
    setRenameValue(
      props.renameName ? (props.renameName(tab) ?? "") : tab.title,
    );
    setRenaming(tab.id);
  };
  createEffect(() => {
    const tab = props.tabs.find(
      (candidate) => props.saveAsRequested?.(candidate) === true,
    );
    if (!tab) return;
    props.clearSaveAsRequest?.();
    if (!canRename(tab) || props.onSaveAs === undefined) return;
    setRenameError(undefined);
    setSavingAs(true);
    setRenameValue(`${tab.title} copy`);
    setRenaming(tab.id);
  });
  createEffect(() => {
    const tab = props.tabs.find(
      (candidate) => props.renameProblem?.(candidate) !== undefined,
    );
    if (!tab) return;
    startRename(tab);
    setRenameError(props.renameProblem?.(tab));
    props.clearRenameProblem?.(tab);
  });
  const finishRename = async (
    tab: T,
    title: string,
    keepEditing = true,
  ): Promise<void> => {
    if (renaming() !== tab.id || renamePending()) return;
    if (!title.trim() || !canRename(tab)) {
      setRenaming(undefined);
      return;
    }
    setRenamePending(true);
    try {
      const result = savingAs()
        ? props.onSaveAs?.(tab, title.trim())
        : props.onRename?.(tab, title.trim());
      const error = result instanceof Promise ? await result : result;
      if (renaming() !== tab.id) return;
      if (error && keepEditing) {
        setRenameError(error);
        return;
      }
      setRenaming(undefined);
      if (keepEditing) focusTab(tab);
    } catch (error) {
      if (renaming() === tab.id) {
        if (keepEditing)
          setRenameError(
            error instanceof Error
              ? error.message
              : "The name could not be changed.",
          );
        else setRenaming(undefined);
      }
    } finally {
      setRenamePending(false);
    }
  };
  const menuGroups = (tab: T): readonly ResolvedMenuGroup[] => [
    ...(documentTab(tab) || canRename(tab)
      ? [
          {
            group: "workflow-document",
            items: [
              ...(canRename(tab)
                ? [
                    {
                      id: "workflow.rename",
                      label: message("shell.workflowTabs.rename"),
                      action: { kind: "host", action: "workflow.rename" },
                    } satisfies MenuActionItem,
                  ]
                : []),
              ...(documentTab(tab)
                ? [
                    {
                      id: "workflow.duplicate",
                      label: message("shell.workflowTabs.duplicate"),
                      action: { kind: "host", action: "workflow.duplicate" },
                      disabled: props.onDuplicate === undefined,
                    } satisfies MenuActionItem,
                  ]
                : []),
            ],
          } satisfies ResolvedMenuGroup,
        ]
      : []),
    ...(tab.editorKind !== "page"
      ? [
          {
            group: "workflow-placement",
            items: [
              ...(props.onSplitRight !== undefined
                ? [
                    {
                      id: "workflow.splitRight",
                      label: message("shell.workflowTabs.splitRight"),
                      action: { kind: "host", action: "workflow.splitRight" },
                      ...(props.canSplit?.(tab) === false
                        ? { disabled: true }
                        : {}),
                    } satisfies MenuActionItem,
                  ]
                : []),
              ...(props.onSplitDown !== undefined
                ? [
                    {
                      id: "workflow.splitDown",
                      label: message("shell.workflowTabs.splitDown"),
                      action: { kind: "host", action: "workflow.splitDown" },
                      ...(props.canSplit?.(tab) === false
                        ? { disabled: true }
                        : {}),
                    } satisfies MenuActionItem,
                  ]
                : []),
              ...(props.onUnsplit !== undefined
                ? [
                    {
                      id: "workflow.unsplit",
                      label: message("shell.workflowTabs.unsplit"),
                      action: { kind: "host", action: "workflow.unsplit" },
                    } satisfies MenuActionItem,
                  ]
                : []),
              ...(props.onPopOut !== undefined
                ? [
                    {
                      id: "workflow.openWindow",
                      label: message("shell.chrome.moveToNewWindow"),
                      action: { kind: "host", action: "workflow.openWindow" },
                    } satisfies MenuActionItem,
                  ]
                : []),
              {
                id: "workflow.share",
                label: message("shell.workflowTabs.share"),
                action: { kind: "host", action: "workflow.share" },
                disabled: !props.canShare(tab),
              },
            ],
          } satisfies ResolvedMenuGroup,
        ]
      : props.canShare(tab)
        ? [
            {
              group: "workflow-placement",
              items: [
                {
                  id: "workflow.share",
                  label: message("shell.workflowTabs.share"),
                  action: { kind: "host", action: "workflow.share" },
                },
              ],
            } satisfies ResolvedMenuGroup,
          ]
        : []),
    ...(tab.editorKind !== "page"
      ? [
          {
            group: "workflow-settings",
            items: [
              ...(props.previews !== undefined &&
              props.onSetPreviews !== undefined
                ? [
                    {
                      id: "workflow.previews",
                      label: message("shell.workflowTabs.livePreviews"),
                      ...(isReadOnly(tab) ? { disabled: true } : {}),
                      children: WORKFLOW_PREVIEW_MODES.map(
                        (mode) =>
                          ({
                            id: `workflow.previews.${mode ?? "inherit"}`,
                            label: message(
                              `shell.workflowTabs.preview.${mode ?? "inheritGlobal"}`,
                            ),
                            checked: (props.previews!(tab) ?? null) === mode,
                            action: {
                              kind: "host",
                              action: "workflow.setPreviews",
                              params: { mode },
                            },
                          }) satisfies MenuActionItem,
                      ),
                    } satisfies MenuSubmenuItem,
                  ]
                : []),
              ...(documentTab(tab) &&
              props.imageStorageFloat16 !== undefined &&
              props.onSetImageStorageFloat16 !== undefined
                ? [
                    {
                      id: "workflow.imageStorage",
                      label: message("shell.workflowTabs.imageStorage"),
                      disabled: isReadOnly(tab),
                      children: [false, true].map(
                        (enabled) =>
                          ({
                            id: `workflow.imageStorage.${enabled ? "float16" : "full"}`,
                            label: message(
                              `shell.workflowTabs.imageStorage.${enabled ? "float16" : "full"}`,
                            ),
                            ...(enabled
                              ? {
                                  description: message(
                                    "shell.workflowTabs.imageStorage.notice",
                                  ),
                                }
                              : {}),
                            checked:
                              props.imageStorageFloat16!(tab) === enabled,
                            action: {
                              kind: "host",
                              action: "workflow.setImageStorageFloat16",
                              params: { enabled },
                            },
                          }) satisfies MenuActionItem,
                      ),
                    } satisfies MenuSubmenuItem,
                  ]
                : []),
              ...(props.targets !== undefined && props.onSetTarget !== undefined
                ? [
                    {
                      id: "workflow.target",
                      label: message("shell.workflowTabs.queuesTo"),
                      disabled: props.isFrozen(tab),
                      children: props.targets.map(
                        (target) =>
                          ({
                            id: `workflow.target.${target.id}`,
                            label: target.label,
                            checked: props.targetId?.(tab) === target.id,
                            action: {
                              kind: "host",
                              action: "workflow.target",
                              params: { id: target.id },
                            },
                          }) satisfies MenuActionItem,
                      ),
                    } satisfies MenuSubmenuItem,
                  ]
                : []),
            ],
          } satisfies ResolvedMenuGroup,
        ]
      : []),
    {
      group: "workflow-close",
      items: [
        {
          id: "workflow.close",
          label: message("shell.workflowTabs.closeMenu"),
          action: { kind: "host", action: "workflow.close" },
        },
        {
          id: "workflow.closeOthers",
          label: message("shell.workflowTabs.closeOthers"),
          action: { kind: "host", action: "workflow.closeOthers" },
          disabled: props.onCloseOthers === undefined || props.tabs.length < 2,
        },
      ],
    },
  ];
  const focusTab = (tab: T): void => {
    // Save as replaces the tab, so focus moves to the one that took its place.
    (
      document.getElementById(workflowTabDomId(tab.id)) ??
      document.getElementById(workflowTabDomId(props.activeId))
    )?.focus();
  };
  const invokeMenu = (tab: T, item: MenuActionItem): void => {
    setMenu(undefined);
    focusTab(tab);
    if (item.id === "workflow.rename") startRename(tab);
    if (item.id === "workflow.duplicate") props.onDuplicate?.(tab);
    if (item.id === "workflow.close") props.onClose(tab);
    if (item.id === "workflow.closeOthers") props.onCloseOthers?.(tab);
    if (item.id.startsWith("workflow.target."))
      props.onSetTarget?.(tab, item.id.slice("workflow.target.".length));
    if (item.id === "workflow.share") props.onShare(tab);
    if (item.id.startsWith("workflow.previews.")) {
      const suffix = item.id.slice("workflow.previews.".length);
      props.onSetPreviews?.(
        tab,
        suffix === "inherit" ? null : (suffix as PreviewMode),
      );
    }
    if (item.id.startsWith("workflow.imageStorage.")) {
      props.onSetImageStorageFloat16?.(
        tab,
        item.id === "workflow.imageStorage.float16",
      );
    }
    if (item.id === "workflow.openWindow") props.onPopOut?.(tab);
    if (item.id === "workflow.splitRight") props.onSplitRight?.(tab);
    if (item.id === "workflow.splitDown") props.onSplitDown?.(tab);
    if (item.id === "workflow.unsplit") props.onUnsplit?.();
  };
  const label = (tab: T): string =>
    [
      tab.title,
      props.runState?.(tab) === "queued"
        ? message("executionLog.status.queued")
        : props.runState?.(tab) === "running"
          ? message("executionLog.status.running")
          : props.runState?.(tab) === "finished"
            ? message("executionLog.status.completed")
            : props.runState?.(tab) === "failed"
              ? message("executionLog.status.error")
              : undefined,
      props.isDirty(tab)
        ? message("shell.workflowTabs.state.unsavedChanges")
        : undefined,
      props.isShared(tab)
        ? message("shell.workflowTabs.state.shared")
        : undefined,
      props.isFrozen(tab)
        ? message("shell.workflowTabs.state.executionSnapshot")
        : undefined,
    ]
      .filter((value) => value !== undefined)
      .join(", ");
  const focusAndActivate = (
    from: T,
    direction: -1 | 1 | "first" | "last",
  ): void => {
    if (props.tabs.length === 0) return;
    const current = props.tabs.findIndex((tab) => tab.id === from.id);
    const next =
      direction === "first"
        ? props.tabs[0]
        : direction === "last"
          ? props.tabs.at(-1)
          : props.tabs[
              (current + direction + props.tabs.length) % props.tabs.length
            ];
    if (!next) return;
    const trigger = document.getElementById(
      workflowTabDomId(next.id),
    ) as HTMLButtonElement | null;
    trigger?.focus();
    props.onActivate(new MouseEvent("click"), next);
  };
  const onTabKeyDown = (event: KeyboardEvent, tab: T): void => {
    const direction =
      event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowLeft"
          ? -1
          : event.key === "Home"
            ? "first"
            : event.key === "End"
              ? "last"
              : undefined;
    if (direction !== undefined) {
      event.preventDefault();
      focusAndActivate(tab, direction);
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      props.onClose(tab);
    }
  };
  return (
    <nav
      ref={(root) => props.setRoot(root)}
      class="workflow-tabs"
      data-testid="tab-bar"
      aria-label={props.label ?? message("shell.workflowTabs.documents")}
    >
      {/* Keep close/new buttons outside the tablist without changing visual scroll order. */}
      <div
        class="visually-hidden"
        role="tablist"
        aria-label={props.label ?? message("shell.workflowTabs.openWorkflows")}
        aria-owns={props.tabs.map((tab) => workflowTabDomId(tab.id)).join(" ")}
      />
      <div
        class="workflow-tablist"
        data-tooltip-session="workflow-tabs"
        data-tooltip-session-return
        on:wheel={scrollTabRow}
      >
        <For each={props.tabs}>
          {(tab, index) => (
            <>
              <Show when={props.dropIndex === index()}>
                <div class="tab-drop-slot" aria-hidden="true" />
              </Show>
              <div
                classList={{
                  tab: true,
                  active: tab.id === props.activeId,
                  dragging: props.draggedId === tab.id,
                }}
                data-frozen={props.isFrozen(tab) ? "true" : undefined}
                data-shared={props.isShared(tab) ? "true" : undefined}
                data-tab-id={tab.id}
                data-drop-index={
                  props.draggedId === tab.id ? props.insertionIndex : undefined
                }
                onPointerDown={(event) => props.onPointerDown(event, tab)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  props.onActivate(event, tab);
                  if (event.clientX === 0 && event.clientY === 0) {
                    // Keyboard-initiated menu (ContextMenu key / Shift+F10): anchor to the tab.
                    const rect = document
                      .getElementById(workflowTabDomId(tab.id))
                      ?.getBoundingClientRect();
                    setMenu({
                      tab,
                      x: (rect?.left ?? 0) + 8,
                      y: (rect?.bottom ?? 0) - 2,
                    });
                    return;
                  }
                  setMenu({ tab, x: event.clientX, y: event.clientY });
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  props.onClose(tab);
                }}
              >
                {props.renderLeading?.(tab)}
                <Show
                  when={renaming() !== tab.id}
                  fallback={
                    <span class="tab-select">
                      <ProductRunIcon
                        icon={workflowTabIcon(tab, props.isFrozen(tab))}
                        running={props.runState?.(tab) === "running"}
                        queued={props.runState?.(tab) === "queued"}
                        result={
                          props.runState?.(tab) === "finished"
                            ? "finished"
                            : props.runState?.(tab) === "failed"
                              ? "failed"
                              : undefined
                        }
                      />
                      <ProductTextInput
                        class="tab-rename"
                        aria-label={
                          savingAs()
                            ? message("command.workflow.saveAs")
                            : message("shell.workflowTabs.rename")
                        }
                        value={renameValue()}
                        invalid={renameError() !== undefined}
                        aria-describedby={
                          renameError() ? `rename-error-${tab.id}` : undefined
                        }
                        readOnly={renamePending()}
                        placeholder={tab.title}
                        onInput={(event) => {
                          setRenameValue(event.currentTarget.value);
                          setRenameError(undefined);
                        }}
                        ref={(input) => {
                          renameInput = input;
                          queueMicrotask(() => {
                            input.focus();
                            input.select();
                          });
                        }}
                        onPointerDown={(event) => event.stopPropagation()}
                        onBlur={(event) => {
                          const input = event.currentTarget;
                          queueMicrotask(() => {
                            // Replacing a tab's shared snapshot can replace its input without leaving the edit.
                            if (!input.isConnected) return;
                            // Leaving a Save As name cancels it rather than adding a workflow.
                            if (renameError() || renamePending() || savingAs())
                              setRenaming(undefined);
                            else void finishRename(tab, input.value, false);
                          });
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === "Escape") {
                            event.preventDefault();
                            setRenaming(undefined);
                            focusTab(tab);
                          } else if (event.key === "Enter") {
                            event.preventDefault();
                            finishRename(tab, event.currentTarget.value);
                          }
                        }}
                      />
                      <Show when={renameError()}>
                        {(error) => (
                          <Portal>
                            <ProductRefusal
                              id={`rename-error-${tab.id}`}
                              balanced
                              ref={(element) => {
                                const place = (): void => {
                                  if (!renameInput) return;
                                  element.style.maxWidth = `${window.innerWidth - 16}px`;
                                  const placement = placeFloatingSurface({
                                    surface: element.getBoundingClientRect(),
                                    anchor: renameInput.getBoundingClientRect(),
                                    bounds: {
                                      left: 0,
                                      top: 0,
                                      right: window.innerWidth,
                                      bottom: window.innerHeight,
                                    },
                                    direction: "block",
                                    margin: 8,
                                    gap: 6,
                                  });
                                  element.style.left = `${placement.left}px`;
                                  element.style.top = `${placement.top}px`;
                                };
                                queueMicrotask(place);
                                window.addEventListener("resize", place);
                                window.addEventListener("scroll", place, true);
                                onCleanup(() => {
                                  window.removeEventListener("resize", place);
                                  window.removeEventListener(
                                    "scroll",
                                    place,
                                    true,
                                  );
                                });
                              }}
                            >
                              {error()}
                            </ProductRefusal>
                          </Portal>
                        )}
                      </Show>
                    </span>
                  }
                >
                  <button
                    id={workflowTabDomId(tab.id)}
                    class="tab-select"
                    role="tab"
                    data-tooltip-label={props.tooltip?.(tab) ?? tab.title}
                    data-tooltip-picture={
                      tab.editorKind === "graph" ? "" : undefined
                    }
                    aria-label={label(tab)}
                    aria-selected={tab.id === props.activeId}
                    aria-controls={props.panelId ?? "workflow-editor-panel"}
                    tabindex={tab.id === props.activeId ? 0 : -1}
                    onClick={(event) => props.onActivate(event, tab)}
                    onKeyDown={(event) => onTabKeyDown(event, tab)}
                  >
                    <ProductRunIcon
                      icon={workflowTabIcon(tab, props.isFrozen(tab))}
                      running={props.runState?.(tab) === "running"}
                      queued={props.runState?.(tab) === "queued"}
                      result={
                        props.runState?.(tab) === "finished"
                          ? "finished"
                          : props.runState?.(tab) === "failed"
                            ? "failed"
                            : undefined
                      }
                    />
                    <span
                      class="tab-title"
                      data-tooltip-visible-label
                      onDblClick={() => startRename(tab)}
                    >
                      {tab.title}
                    </span>
                  </button>
                </Show>
                <span class="tab-affordance">
                  <Show when={props.isDirty(tab)}>
                    <span class="tab-dirty" aria-hidden="true" />
                  </Show>
                  <button
                    class="tab-close"
                    data-testid="tab-close"
                    aria-label={message("shell.workflowTabs.close", {
                      title: tab.title,
                    })}
                    tabindex={tab.id === props.activeId ? 0 : -1}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onClose(tab);
                    }}
                  >
                    <Icon icon={X} />
                  </button>
                </span>
              </div>
            </>
          )}
        </For>
        <Show when={props.dropIndex === props.tabs.length}>
          <div class="tab-drop-slot" aria-hidden="true" />
        </Show>
        <Show when={props.showNew !== false}>
          <Show
            when={newItems().length > 0}
            fallback={
              <button
                class="tab-new"
                data-testid="new-tab"
                data-tooltip-label={message("shell.workflow.new")}
                aria-label={message("shell.workflow.new")}
                onClick={props.onNew}
              >
                <Icon icon={Plus} />
              </button>
            }
          >
            <span class="tab-new-menu" data-testid="new-tab">
              <ProductMenu
                label={message("templatesEntry.newTab")}
                items={newItems()}
                icon={Plus}
                iconOnly
                fill="quiet"
              />
            </span>
          </Show>
        </Show>
      </div>
      <Show when={menuPresence.value()} keyed>
        {(current) => (
          <ProductCascadingMenu
            anchor={current}
            entries={menuFlat(menuGroups(current.tab))}
            closing={menuPresence.closing()}
            onInvoke={(item) => invokeMenu(current.tab, item)}
            onClose={(reason) => {
              setMenu(undefined);
              if (reason === "escape") focusTab(current.tab);
            }}
          />
        )}
      </Show>
    </nav>
  );
}
