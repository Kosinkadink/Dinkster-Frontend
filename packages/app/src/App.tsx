/**
 * Dinkster shell: tab bar, canvas, queue rail, outputs, problems, status.
 * It uses the real signal store and backend loop.
 */

import {
  createEffect,
  createMemo,
  createSignal as createSolidSignal,
  For,
  Index,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import { canvasPaintTokens, widgetValueText } from "@dinkster/canvas";
import {
  copyText,
  ProductCanvasHint,
  ProductNoDocument,
  ProductList,
  ProductListRow,
  animateProductNumber,
  createProductMenuPresence,
  createPageLoad,
  ProductDisclosure,
  ProductScrollbar,
} from "@dinkster/ui";
import { productMotion } from "@dinkster/core";
import { BrandMark } from "./BrandMark.js";
import { failureMessage } from "./request-failure.js";
import { StatusBar } from "./StatusBar.js";
import { AppToasts } from "./AppToasts.js";
import {
  activeLocale,
  asNodeId,
  asPromptId,
  diag,
  documentIdentityOf,
  documentResolver,
  executionKey,
  exposedParameters,
  exposedPreviews,
  nodeStatesFromDinksterJob,
  parseDinksterRuntimePath,
  resolveImportedNodePacks,
  t,
  type CollectionEntry,
  type Diagnostic,
  type ExtensionHostUiContributionV1,
  type Json,
  type MenuItem,
  type MessageParams,
  type ReadonlySignal,
  type ResolvedMenuGroup,
  type SharedDocumentSession,
} from "@dinkster/core";
import type {
  DinksterValuesClient,
  ExecutionState,
  ExecutionStatus,
  LibraryProject,
} from "@dinkster/client";
import { fetchRequest, RequestFailure } from "@dinkster/client";
import {
  ProjectImportDialog,
  type ProjectImportKind,
} from "./ProjectImportDialog.js";
import { engineProjectRead, engineProjectsRead } from "./engine-reads.js";
import { BlueprintIcon, reportProductEvent } from "@dinkster/ui";
import Database from "lucide-solid/icons/database";
import FolderOpen from "lucide-solid/icons/folder-open";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import Check from "lucide-solid/icons/check";
import Trash2 from "lucide-solid/icons/trash-2";
import Images from "lucide-solid/icons/images";
import Blocks from "lucide-solid/icons/blocks";
import Library from "lucide-solid/icons/library";
import ScrollText from "lucide-solid/icons/scroll-text";
import Server from "lucide-solid/icons/server";
import Users from "lucide-solid/icons/users";
import Workflow from "lucide-solid/icons/workflow";
import LayoutTemplate from "lucide-solid/icons/layout-template";
import type { LucideIcon } from "lucide-solid";
import {
  defaultProductStrings,
  ProductImageUnavailable,
  ProductSpellcheckProvider,
  ProductStringsProvider,
} from "@dinkster/ui";
import {
  backendConnectionStatus,
  currentGraphId,
  GLOBAL_PROBLEMS_OWNER,
  isReadOnlyTab,
  LIBRARY_SCOPE,
  viewInstancePath,
  visibleProblems,
  type AppState,
  type Backend,
  type Tab,
} from "./app-state.js";
import {
  formatWorkflowDeepLink,
  resolveDeepLinkBackend,
} from "./connection-profiles.js";
import { LogPanel } from "./LogPanel.js";
import { BoundaryPanel } from "./BoundaryPanel.js";
import { CanvasHost, coreOccurrencePlanner } from "./CanvasHost.js";
import { tabPicture } from "./tab-picture.js";
import { CanvasViewControls } from "./CanvasChrome.js";
import { ProductCascadingMenu } from "@dinkster/ui";
import { menuFlat } from "./menu-target.js";
import {
  blueprintsSource,
  boardsSource,
  formatCollectionDate,
  historyRunOfEntry,
  historySource,
  packsSource,
  runIdOfEntry,
  runsSource,
  workflowsSource,
  type TemplateCollectionRef,
} from "./collections.js";
import {
  ExecutionOpenButton,
  executionProgress,
  executionStatusLabel,
} from "./ExecutionActivityCard.js";
import { runAttributionLabel } from "./run-attribution.js";
import { executionActivity } from "./execution-activity.js";
import { CollectionPanel } from "./CollectionPanel.js";
import {
  executionProblemDiagnostics,
  groupNodeProblems,
  problemKindOf,
  resolveNodeOccurrence,
  sameProblemPlaces,
  uniqueProblemDiagnostics,
  withoutPassedOnDefaults,
} from "./problem-display.js";
import { Icon } from "./Icon.js";
import { LibraryPanel } from "./LibraryPanel.js";
import {
  APP_EDITOR_KIND,
  GLSL_EDITOR_KIND,
  GRAPH_EDITOR_KIND,
  type EditorHostContext,
} from "./editors.js";
import {
  builtinEditorBindings,
  builtinEditorRoles,
} from "./builtin-bindings.js";
import { AppView } from "./AppView.js";
import { GlslEditor } from "./GlslEditor.js";
import { ProductNotice } from "./ProductForm.js";
import { ProductButton } from "./ProductControls.js";
import {
  ProductButton as SharedProductButton,
  ProductConfirmation,
  ProductConfirmationDialog,
  ProductErrorBanner,
  ProductIcon,
  ProductIconButton,
  ProductMenu,
  ProductProjectMenu,
  ProductSegmented,
  type ProductAttention,
  type ProductMenuItem,
  type ProductProject,
  ProductWindowAction,
  ProductWindowToolbar,
  ProductBrandMark,
  useFieldFocus,
} from "@dinkster/ui";
import PanelTop from "lucide-solid/icons/panel-top";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import type { ShellNavigation } from "./Shell.js";
import { createLibraryErrorTracker } from "./home-recovery.js";
import {
  AccountControl,
  createAccountSession,
  MachineSignInDialog,
} from "./AccountControl.js";
import "@dinkster/ui/styles.css";
import { ProductEmptyState } from "./ProductSurfaces.js";
import { ExtensionsPanel } from "./ExtensionsPanel.js";
import {
  beginRegionResize,
  REGION_SIZE_BOUNDS,
  type ShellRegion,
} from "./shell-layout.js";
import { TemplatesPage } from "./TemplatesPage.js";
import { EditorFirstRunSetup } from "./EditorFirstRunSetup.js";
import { NodeCatalogRecovery } from "./NodeCatalogRecovery.js";
import type { SetupStatus } from "./SetupForm.js";
import { useSignal } from "./solid-adapter.js";
import {
  comboFromEvent,
  isNativeTextScopeTarget,
  shortcutSuppressed,
  type CommandRegistry,
  type KeybindingRegistry,
} from "./settings.js";
import { SettingsDialog, type SettingsViewState } from "./SettingsDialog.js";
import { SubgraphDefinitionsDialog } from "./SubgraphDefinitionsDialog.js";
import { ModelReviewDialogs } from "./ModelReviewDialogs.js";
import { AssetsBody } from "./AssetsBody.js";
import { CollabPanel } from "./CollabPanel.js";
import { ProductModalSurface as ModalSurface } from "@dinkster/ui";
import {
  attachDomTooltips,
  resolveCanvasTooltip,
  TooltipController,
  type DomTooltipTarget,
} from "./tooltips.js";
import {
  activateProblem,
  ProblemsPanel,
  type ProblemFixActions,
} from "./ProblemsPanel.js";
import {
  problemFixDescription,
  problemFixIcon,
  problemFixIsImmediate,
  problemFixLabel,
  problemFixLabels,
  problemFixMessage,
} from "./problem-fixes.js";
import { useSelectionContext } from "./selection-context.js";
import { stoppedRepeats } from "./region-iteration.js";
import { ProductSelect } from "./ProductSelect.js";
import { BackendsPanel } from "./BackendsPanel.js";
import {
  createAreaNavigation,
  type NavigationDirection,
} from "./navigation-history.js";
import { StoragePanel } from "./StoragePanel.js";
import { urlForView } from "./shell-route.js";
import {
  activeProjectId,
  clearProjectBrowserState,
  DEFAULT_PROJECT_ID,
  PROJECT_URL_PARAM,
} from "./projects.js";
import {
  desktopBridge,
  isProjectBackend,
  type DesktopPanelPlacement,
  type DesktopWindowContext,
  type DesktopWindowLayout,
} from "./desktop-bridge.js";
import { coordinateBrowserWindows } from "./browser-window-layout.js";
import { ResourcesPanel } from "./ResourcesPanel.js";
import { NodeHelpPanel } from "./help/NodeHelpPanel.js";
import { useAppMessage } from "./locale.js";
import {
  shortcutKeys,
  UniversalSearch,
  UniversalSearchTrigger,
} from "./UniversalSearch.js";
import {
  bindSearchCatalog,
  registerCoreSearchProviders,
} from "./universal-search.js";
import { NodeInstallPrompt } from "./NodeInstallPrompt.js";
import { ProjectNeedsPrompt } from "./ProjectNeedsPrompt.js";
import { HostUiProviderHost } from "./host-ui.js";
import {
  activePanelIndicator,
  ActivityBarButton,
  DockZoneHost,
  FloatingPanelHost,
  IconBar,
  PanelIndicatorBadge,
  positionResizeGrip,
  ShellRegionIcon,
  ShellResizeHandle,
  ShellTooltip,
  windowBarPlatform,
} from "./ShellChrome.js";
import { PanelDragOverlay } from "./PanelDragOverlay.js";
import { TabDragGhost } from "./TabDragGhost.js";
import {
  canDockInZone,
  DOCK_ZONE_IDS,
  type DockZoneId,
} from "./dock-layout.js";
import {
  movePanel,
  panelDockZone,
  returnPanelToZone,
  setPanelOpen,
  zoneSectionsView,
  zoneTabsView,
} from "./panel-location.js";
import {
  aggregatePanelIndicators,
  type PanelIndicator,
  type PanelPlacement,
} from "./panels.js";
import {
  beginPanelDragModel,
  createPanelDragSnapshot,
  movePanelDragModel,
  panelDragPointerDisposition,
  panelDragReleaseAction,
  rollbackPanelDragModel,
  type PanelDragModel,
  type PanelDragTabFit,
  type PanelDragRect,
  type PanelDragSectionGeometry,
  type PanelDragVisibleZoneGeometry,
} from "./panel-drag.js";
import {
  WorkflowTabs,
  workflowTabDomId,
  workflowTabIcon,
} from "./WorkflowTabs.js";
import { isPageTab, PageTabPanel } from "./page-tabs.js";
import type { AppTab } from "./app-page-tabs.js";
import { WorkflowQueueControl } from "./WorkflowQueueControl.js";
import { EngineRunControl } from "./EngineRunControl.js";
import {
  ChosenRun,
  RunDetails,
  RunActivityControl,
  RunRow,
  tookText,
  type ChosenRunFact,
  RunSection,
  placeInLine,
  runAge,
  runIsPending,
  useNow,
} from "./RunControls.js";
import {
  ExecutedImageViewer,
  ViewerImage,
  executionOutputProvenance,
  isViewerTab,
  restoreViewerTabs,
  type ExecutionOutputProvenance,
} from "./ExecutedImageViewer.js";
import {
  executedFiles,
  executedImageInventory,
  executedImageLabel,
  executedMediaItems,
  isPlayableMedia,
  type ExecutedImage,
} from "./executed-image-inventory.js";
import {
  ExecutionSquare,
  RunSquare,
  fileIcon,
  runStatusIcon,
} from "./RunThumbnail.js";
import {
  beginTabDragModel,
  moveTabDragModel,
  rollbackTabDragModel,
  tabDragPointerDisposition,
  tabDragReleaseAction,
  type TabDragSlot,
} from "./tab-reorder.js";
import {
  dissolveGroup,
  findGroup,
  focusGroup,
  layoutGroups,
  moveTabToGroup,
  repairEditorLayout,
  setActiveTab,
  setGroupTabOrder,
  setSplitRatioAt,
  singleGroupLayout,
  splitGroup,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  type EditorGroup,
  type EditorLayout,
  type SplitPath,
} from "./editor-layout.js";
import {
  computeSplitRects,
  splitDropOperation,
  splitDropPreviewRect,
  splitDropTargetAt,
  splitRatioAtPointer,
  type SplitDividerRect,
  type SplitDropTarget,
  type SplitRect,
} from "./editor-split-rects.js";
import RotateCcw from "lucide-solid/icons/rotate-ccw";

/**
 * Apply a reordering of one group's tabs to the global tab list: the
 * group's members take their new relative order while every other tab
 * keeps its position. With a single group this is a full reorder.
 */
const applySubsetOrder = <T extends { readonly id: string }>(
  all: readonly T[],
  subset: readonly string[],
): readonly T[] => {
  const byId = new Map(all.map((item) => [item.id, item]));
  const member = new Set(subset);
  const queue = subset.filter((id) => byId.has(id));
  let next = 0;
  return all.map((item) =>
    member.has(item.id) ? byId.get(queue[next++]!)! : item,
  );
};

/**
 * The layout a pane drop would produce: center zone moves the tab into
 * the target group, edge zones split it. Returns the same layout object
 * when the drop would change nothing (so callers can detect refusal).
 */
const splitDropNextLayout = (
  layout: EditorLayout,
  target: SplitDropTarget,
  tabId: string,
): EditorLayout => {
  const operation = splitDropOperation(target.zone);
  if (operation.kind === "move") {
    const source = layoutGroups(layout.root).find((group) =>
      group.tabIds.includes(tabId),
    );
    if (source?.id === target.groupId) return layout;
    return moveTabToGroup(layout, tabId, target.groupId);
  }
  return splitGroup(
    layout,
    target.groupId,
    operation.direction,
    tabId,
    operation.position,
  );
};

const APP_MENU_COMMAND_GROUPS = [
  {
    group: "10-menus",
    items: [
      {
        submenu: "appMenu.file",
        ids: [
          "workflow.open",
          "workflow.importFile",
          "workflow.save",
          "workflow.saveAs",
          "workflow.export",
        ],
      },
      {
        submenu: "appMenu.edit",
        ids: [
          "edit.undo",
          "edit.redo",
          "edit.selectAll",
          "subgraph.manageDefinitions",
        ],
      },
      {
        submenu: "appMenu.view",
        ids: [
          "view.zoomIn",
          "view.zoomOut",
          "view.fitSelection",
          "layout.customize",
        ],
      },
    ],
  },
  { group: "50-settings", items: ["settings.open"] },
] as const;

/** Rows that stay in place, dimmed, while there is nothing for them to do yet. */
const APP_MENU_DIMMED_WHEN_UNAVAILABLE = new Set(["edit.undo", "edit.redo"]);

/** A Dinkster menu row that is not a command, such as the account's while the left bar is hidden. */
export interface AppMenuAction {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  /** Absent for a row that only informs or opens children. */
  readonly run?: () => void;
  /** Rows of a submenu this row opens. */
  readonly children?: readonly AppMenuAction[];
}

const appMenuItem = (action: AppMenuAction): MenuItem => ({
  id: action.id,
  label: action.label,
  ...(action.hint ? { hint: action.hint } : {}),
  ...(action.children !== undefined
    ? { children: action.children.map(appMenuItem) }
    : {
        action: { kind: "host", action: action.id },
        ...(action.run === undefined ? { disabled: true } : {}),
      }),
});

const flatAppMenuActions = (
  actions: readonly AppMenuAction[],
): readonly AppMenuAction[] =>
  actions.flatMap((action) => [
    action,
    ...flatAppMenuActions(action.children ?? []),
  ]);

export function DinksterAppMenu(props: {
  commands: CommandRegistry;
  keybindings: KeybindingRegistry;
  disabled?: boolean;
  /** Signals that invalidate ContextMenu's deliberate per-open snapshot. */
  invalidationSignals?: () => readonly ReadonlySignal<unknown>[];
  /** Rows before the commands, in their own group. */
  account?: () => readonly AppMenuAction[];
}) {
  const message = useAppMessage();
  const [open, setOpen] = createSolidSignal(false);
  const [anchor, setAnchor] = createSolidSignal({ x: 0, y: 0 });
  const menuPresence = createProductMenuPresence(() =>
    open() ? anchor() : undefined,
  );
  let root!: HTMLDivElement;
  let button!: HTMLButtonElement;
  let stopInvalidation = (): void => {};
  const close = (restoreFocus = false): void => {
    stopInvalidation();
    stopInvalidation = () => {};
    setOpen(false);
    if (restoreFocus) queueMicrotask(() => button.focus());
  };
  const commandItem = (id: string): MenuItem[] => {
    const command = props.commands.get(id);
    const shortcut = props.keybindings.combo(id);
    return command
      ? [
          {
            id,
            label: command.label,
            ...(shortcut ? { shortcut } : {}),
            action: { kind: "host", action: id },
            ...(command.enabled?.() === false ? { disabled: true } : {}),
            ...(APP_MENU_DIMMED_WHEN_UNAVAILABLE.has(id)
              ? { keepWhenDisabled: true }
              : {}),
          },
        ]
      : [];
  };
  const groups = (): readonly ResolvedMenuGroup[] => [
    ...accountGroup(),
    ...APP_MENU_COMMAND_GROUPS.flatMap(
      ({ group, items: entries }): ResolvedMenuGroup[] => {
        const items = entries.flatMap((entry): MenuItem[] => {
          if (typeof entry === "string") return commandItem(entry);
          const children = entry.ids.flatMap(commandItem);
          return children.length > 0
            ? [{ id: entry.submenu, label: message(entry.submenu), children }]
            : [];
        });
        return items.length > 0 ? [{ group, items }] : [];
      },
    ),
  ];
  const accountGroup = (): ResolvedMenuGroup[] => {
    const actions = props.account?.() ?? [];
    return actions.length === 0
      ? []
      : [
          {
            group: "00-account",
            items: actions.map(appMenuItem),
          },
        ];
  };
  const show = (): void => {
    if (menuFlat(groups()).length === 0) return;
    const rect = button.getBoundingClientRect();
    setAnchor({ x: rect.left, y: rect.bottom + 2 });
    setOpen(true);
    const unsubscribes =
      props
        .invalidationSignals?.()
        .map((signal) => signal.subscribe(() => close())) ?? [];
    stopInvalidation = () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  };
  const toggle = (): void => (open() ? close() : show());
  const invoke = (item: MenuItem): void => {
    const account = flatAppMenuActions(props.account?.() ?? []).find(
      (action) => action.id === item.id,
    );
    if (account?.run !== undefined) {
      close();
      button.focus();
      account.run();
      return;
    }
    const command = props.commands.get(item.id);
    if (!command || command.enabled?.() === false) return;
    // The menu itself is transient. Put focus on its persistent trigger
    // before a command can open a native modal so dialog close restoration
    // has a connected element to return to.
    close();
    button.focus();
    command.run();
  };
  onMount(() => {
    const outside = (event: PointerEvent): void => {
      if (
        open() &&
        event.target instanceof Node &&
        !root.contains(event.target)
      )
        close();
    };
    window.addEventListener("pointerdown", outside, true);
    onCleanup(() => {
      stopInvalidation();
      window.removeEventListener("pointerdown", outside, true);
    });
  });
  return (
    <div class="app-menu" ref={root}>
      <ProductWindowAction
        label={message("shell.applicationTitle")}
        labelContent={<ProductBrandMark />}
        icon={() => <ProductBrandMark />}
        ref={button}
        data-testid="dinkster-menu-button"
        disabled={props.disabled}
        aria-haspopup="menu"
        aria-expanded={open()}
        onPointerDown={(event) => {
          if (open()) event.preventDefault();
        }}
        onClick={toggle}
        onKeyDown={(event) => {
          if (!open() && event.key === "ArrowDown") {
            event.preventDefault();
            show();
          } else if (open() && event.key === "Escape") {
            event.preventDefault();
            close();
            button.focus();
          }
        }}
      />
      <Show when={menuPresence.value()} keyed>
        {(position) => (
          <ProductCascadingMenu
            anchor={position}
            entries={menuFlat(groups())}
            closing={menuPresence.closing()}
            onInvoke={invoke}
            onClose={(reason) => close(reason === "escape")}
          />
        )}
      </Show>
    </div>
  );
}

/** Shell-level keybinding dispatch, including explanatory disabled Ctrl+S. */
export function dispatchAppCommandKey(
  app: Pick<AppState, "commands" | "keybindings">,
  event: KeyboardEvent,
  hasActiveTab: boolean,
): void {
  if (event.defaultPrevented) return;
  // Native text surfaces own every key, including the unavailable-save path
  // that intentionally crosses ordinary input and modal suppression.
  if (isNativeTextScopeTarget(event.target)) return;
  const save = app.commands.get("workflow.save");
  if (
    hasActiveTab &&
    save?.enabled?.() === false &&
    app.keybindings.combos("workflow.save").includes(comboFromEvent(event))
  ) {
    // An unavailable Save is the one shortcut that must cross input/modal
    // suppression: otherwise the browser handles Ctrl+S as "save page" and
    // the user gets neither an app save nor the reason it is unavailable.
    event.preventDefault();
    save.run();
    return;
  }
  const commandId = app.keybindings.match(event);
  if (shortcutSuppressed(event)) return;
  if (
    !hasActiveTab &&
    commandId !== "search.open" &&
    commandId !== "settings.open" &&
    commandId !== "workflow.new" &&
    commandId !== "workflow.openTemplateGallery"
  )
    return;
  const command = commandId ? app.commands.get(commandId) : undefined;
  if (!command) return;
  if (command.enabled?.() !== false) {
    event.preventDefault();
    command.run();
  }
}

export function App(props: {
  app: AppState;
  projectOpening?: boolean;
  awaitNodeTables?: boolean;
  initialProjectName?: string | undefined;
  desktopWindow?: {
    readonly context: DesktopWindowContext;
    readonly layout: DesktopWindowLayout;
  };
  /** Under the always-on process: the projects page and project switches stay in this page. */
  shell?: Pick<
    ShellNavigation,
    "openProject" | "showProjects" | "setEditorProjectName" | "recovery"
  > &
    Partial<Pick<ShellNavigation, "setEditorUnsavedBoards" | "projectDeleted">>;
}) {
  useFieldFocus();
  const app = props.app;
  const homeRecovery = props.shell?.recovery;
  const standaloneLibraryErrors = homeRecovery
    ? undefined
    : createLibraryErrorTracker();
  const libraryError = () =>
    homeRecovery
      ? homeRecovery.libraryError()
      : standaloneLibraryErrors?.error();
  const dismissLibraryError = () =>
    homeRecovery
      ? homeRecovery.dismissLibraryError()
      : standaloneLibraryErrors?.dismiss();
  app.homeRecovery = homeRecovery;
  onCleanup(() => app.dispose());
  const browserParams = new URLSearchParams(window.location.search);
  const browserWindowContext: DesktopWindowContext = browserParams.get(
    "dinksterWorkflow",
  )
    ? {
        id: browserParams.get("dinksterWindow") ?? "browser-popout",
        kind: "workflow",
        workflowId: browserParams.get("dinksterWorkflow")!,
      }
    : browserParams.get("dinksterPanel")
      ? {
          id: browserParams.get("dinksterWindow") ?? "browser-popout",
          kind: "panel",
          panelId: browserParams.get("dinksterPanel")!,
          returnPlacement:
            browserParams.get("dinksterPanelReturn") === "rail" ||
            browserParams.get("dinksterPanelReturn") === "bottom"
              ? (browserParams.get("dinksterPanelReturn") as "rail" | "bottom")
              : "dock",
        }
      : { id: "primary", kind: "primary" };
  const [managedContext] = createSolidSignal(
    props.desktopWindow?.context ?? browserWindowContext,
  );
  const [managedLayout, setManagedLayout] =
    createSolidSignal<DesktopWindowLayout>(
      props.desktopWindow?.layout ?? { windows: [browserWindowContext] },
    );
  onMount(() => {
    reportProductEvent({ type: "page-viewed", route: "app" });
    const desktop = desktopBridge();
    if (desktop) {
      onCleanup(desktop.onWindowLayout(setManagedLayout));
      return;
    }
    const coordinator = coordinateBrowserWindows(
      browserWindowContext,
      setManagedLayout,
    );
    onCleanup(() => coordinator.close());
  });
  // dinkster:// links queue in the desktop shell per window; drain on startup
  // (a link may have launched this window) and whenever a new one arrives.
  // A link names the backend that owns the workflow; a link without one
  // targets the same-origin default through the library backend. Links
  // never auto-connect servers: an unconnected backend is a named problem,
  // not a network request.
  const openDeepLink = async (link: {
    readonly projectId: string;
    readonly workflowId: string;
    readonly backendUrl?: string;
  }): Promise<void> => {
    if (link.projectId !== activeProjectId()) return; // routed by the shell; a mismatch means a stale queue entry
    const owner =
      link.backendUrl !== undefined
        ? resolveDeepLinkBackend(app.backends.get(), link.backendUrl)
        : app.libraryBackend()?.id;
    if (owner === undefined) {
      app.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "deepLink.backendNotConnected",
          link.backendUrl !== undefined
            ? `Workflow link: server ${link.backendUrl} is not connected`
            : "Workflow link: default machine is unavailable",
        ),
      ]);
      return;
    }
    const opened = await app.openFromLibrary(link.workflowId, owner);
    if (!opened) {
      app.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "deepLink.openFailed",
          `the linked workflow could not be opened: ${link.workflowId}`,
        ),
      ]);
    }
  };
  onMount(() => {
    const desktop = desktopBridge();
    if (!desktop) return;
    const drain = (): void => {
      void desktop
        .takeDeepLinks()
        .then(async (links) => {
          for (const link of links) await openDeepLink(link);
        })
        .catch(() => {});
    };
    drain();
    onCleanup(desktop.onDeepLinkPending(drain));
  });
  const contributionProblemsOwners = new WeakMap<
    ExtensionHostUiContributionV1,
    symbol
  >();
  const contributionProblemsOwner = (
    contribution: ExtensionHostUiContributionV1,
  ): symbol => {
    const existing = contributionProblemsOwners.get(contribution);
    if (existing) return existing;
    const owner = Symbol("extension-host-ui-problems");
    contributionProblemsOwners.set(contribution, owner);
    return owner;
  };
  const tooltips = new TooltipController(() =>
    app.settings.get<number>("tooltips.delayMs"),
  );
  const [tooltip, setTooltip] = createSolidSignal(tooltips.visible);
  let shellEl!: HTMLElement;
  tooltips.register({
    id: "core.dom",
    resolve: (target, opts) => {
      const dom = target as Partial<DomTooltipTarget>;
      if (dom.kind !== "dom") return undefined;
      const tabId = dom.element
        ?.closest("[data-tab-id]")
        ?.getAttribute("data-tab-id");
      const picture =
        tabId && dom.element?.hasAttribute("data-tooltip-picture")
          ? tabPicture(app, tabId)
          : undefined;
      return dom.label || picture
        ? {
            lines: dom.label
              ? picture
                ? dom.label.split("\n")
                : [dom.label]
              : [],
            ...(picture === undefined ? {} : { picture }),
            ...(dom.shortcut ? { shortcut: dom.shortcut } : {}),
            ...(opts.detailed && dom.detail ? { detail: dom.detail } : {}),
          }
        : undefined;
    },
  });
  tooltips.register({
    id: "core.canvas",
    resolve: (target, opts) => {
      const tab = app.activeTab();
      const registry = tab ? app.registryForTab(tab) : app.registry.get();
      const resolveSchema = registry
        ? tab
          ? documentResolver(tab.store.doc, registry.resolve)
          : registry.resolve
        : () => undefined;
      const widgets = app.widgetRegistryForTab(tab);
      return resolveCanvasTooltip(target, opts, {
        resolveSchema,
        typeDisplayNames: registry?.typeDisplayNames,
        resolvePack: (id) => registry?.packs?.get(id),
        // Reading a value never edits it; a value the view cannot read falls
        // back to its plain text.
        widgetReadout: (row, value) => {
          try {
            const readout = widgets
              .viewsFor(row.spec.widgetType)
              .find((view) => view.id === row.viewId)
              ?.readout?.(value, row.spec);
            if (readout !== undefined) return readout;
            const summary = widgetValueText(
              widgets,
              row.viewId,
              value,
              row.spec,
            );
            return summary === null
              ? []
              : summary === undefined
                ? undefined
                : [summary];
          } catch {
            return undefined;
          }
        },
        // The tooltip's 12px/1.4 lines fit between 8px window margins, after
        // its padding, border and title gap.
        tooltipLines: Math.floor((window.innerHeight - 16 - 21) / 16.8),
      });
    },
  });
  onMount(() => {
    const detach = attachDomTooltips(shellEl, tooltips);
    const unsubscribe = tooltips.subscribe(() => setTooltip(tooltips.visible));
    onCleanup(() => {
      detach();
      unsubscribe();
    });
  });
  const tabs = useSignal(app.tabs);
  const shellTabs = useSignal(app.pages.changed);
  onMount(() => {
    void restoreViewerTabs(app.pages, (backendUrl) => async (digest) => {
      const backend = app.backends
        .get()
        .find((candidate) => candidate.baseUrl === backendUrl);
      await backend?.fileFacts.ensure(digest);
      return backend?.fileFacts.read(digest);
    });
  });
  const settingsRequest = useSignal(app.settingsOpenRequest);
  const activeTabId = useSignal(app.activeTabId);
  const dirtyTabs = useSignal(app.dirtyTabs);
  const documentNameProblems = useSignal(app.documentNameProblems);
  const saveAsRequest = useSignal(app.saveAsRequest);
  const tabResultClears = useSignal(app.clearedTabResults);
  const collabTabs = useSignal(app.collabTabs);
  const boards = useSignal(app.boards.entries);
  const boardsChanged = useSignal(app.boards.changed);
  createEffect(() => {
    boardsChanged();
    props.shell?.setEditorUnsavedBoards?.(
      boards().filter((entry) => app.boards.isDirty(entry.id)).length,
    );
  });
  const boardForTab = (id: string) =>
    boards().find((entry) => `page:board:${entry.id}` === id);
  const executions = useSignal(app.store.executions);
  const problems = useSignal(app.problems);
  const workflowDependenciesChanged = useSignal(
    app.workflowDependenciesChanged,
  );
  const comparisonCompilesChanged = useSignal(app.comparisonCompilesChanged);
  const editFailure = useSignal(app.editFailure);
  const solveDiagnostics = useSignal(app.solveDiagnostics);
  const logs = useSignal(app.logs);
  const overlayPins = useSignal(app.overlayPins);
  const lenses = useSignal(app.lenses);
  const settingsTick = useSignal(app.settings.changed);
  const textSpellcheck = (): boolean => {
    settingsTick();
    return app.settings.get<boolean>("canvas.textSpellcheck");
  };
  const defaultRegistry = useSignal(app.registry);
  const searchShortcut = (): string | undefined => {
    settingsTick();
    return app.keybindings.combo("search.open");
  };
  const appViewEnabled = createMemo((): boolean => {
    settingsTick();
    return app.appViewEnabled;
  });
  const exposureEnabled = createMemo((): boolean => {
    settingsTick();
    return app.exposureEnabled;
  });
  const backends = useSignal(app.backends);
  const backendsTick = useSignal(app.backendsTick);
  const hostUiTick = useSignal(app.hostUiContributions.changed);
  const extensionToolbarPanels = useSignal(app.extensionToolbarPanels);
  const locale = useSignal(activeLocale);
  const message = (key: string, params?: MessageParams): string => {
    locale();
    return t(key, params);
  };
  let holdingUpdateCatalog = false;
  const localUpdating = createMemo((): boolean => {
    backendsTick();
    if (!homeRecovery) return false;
    if (homeRecovery.updating()) {
      holdingUpdateCatalog = true;
      return true;
    }
    if (!holdingUpdateCatalog) return false;
    const localBackend = backends()[0];
    if (localBackend === undefined || app.isOlderPage()) {
      holdingUpdateCatalog = false;
      return false;
    }
    const schemaStatus = localBackend.schemaState.get().status;
    if (
      localBackend.connection.status.get() === "connected" &&
      (schemaStatus === "ready" || schemaStatus === "error")
    ) {
      holdingUpdateCatalog = false;
      return false;
    }
    return true;
  });
  const recoveryProblemsOwner = Symbol("engine-recovery");
  createEffect(() => {
    app.replaceProblems(
      recoveryProblemsOwner,
      homeRecovery?.state() === "failed" && !localUpdating()
        ? [
            diag(
              "error",
              "command",
              "engine.notResponding",
              message("shell.status.notAnsweringSentence"),
            ),
          ]
        : [],
    );
  });
  onCleanup(() => app.clearProblems(recoveryProblemsOwner));
  const modalPanel = useSignal(app.modalPanel);
  const searchOpen = useSignal(app.searchOpen);
  const nodeInstallRequest = useSignal(app.nodeInstallRequest);
  const catalogSetupRequested = useSignal(app.nodeCatalogSetupRequested);
  const projectNeedsReview = useSignal(app.projectNeedsReview);
  createEffect(() => {
    const review = projectNeedsReview();
    if (
      review?.requested !== undefined &&
      review.changes.length > 0 &&
      isProjectBackend(review.backend.baseUrl, review.project.id)
    ) {
      setPanelOpen(app.panels, app.dock, "problems", "right", true);
    }
  });
  const blueprintLibraryRequest = useSignal(app.blueprintLibraryRequest);
  const placementStatus = useSignal(app.placementStatus);
  const detachedWorkflowIds = (): ReadonlySet<string> =>
    new Set(
      managedLayout().windows.flatMap((entry) =>
        entry.kind === "workflow" ? [entry.workflowId] : [],
      ),
    );
  const detachedPanelIds = (): ReadonlySet<string> =>
    new Set(
      managedLayout().windows.flatMap((entry) =>
        entry.kind === "panel" ? [entry.panelId] : [],
      ),
    );
  const windowTabs = (): readonly AppTab[] => {
    const context = managedContext();
    if (context.kind === "workflow")
      return shellTabs().filter((tab) => tab.id === context.workflowId);
    if (context.kind === "panel") return shellTabs();
    const detached = detachedWorkflowIds();
    return shellTabs().filter((tab) => !detached.has(tab.id));
  };
  createEffect(() => {
    const visible = windowTabs();
    const context = managedContext();
    if (context.kind === "panel") return;
    if (!visible.some((tab) => tab.id === activeTabId()))
      app.activeTabId.set(visible[0]?.id ?? "");
  });
  const areaNavigation = createAreaNavigation({
    dock: app.dock,
    panels: app.panels,
    activeTabId: app.activeTabId,
    openTabs: windowTabs,
  });
  onCleanup(() => areaNavigation.dispose());
  const navigationChanged = useSignal(areaNavigation.changed);
  const navigationFocused = useSignal(areaNavigation.focused);
  const navigationPlace = (direction: NavigationDirection) => {
    navigationChanged();
    navigationFocused();
    windowTabs();
    panelsTick();
    dockLayoutState();
    return areaNavigation.place(direction);
  };
  const navigationLabel = (direction: NavigationDirection): string => {
    const place = navigationPlace(direction);
    if (place === undefined)
      return message(
        direction < 0
          ? "shell.history.nothingBack"
          : "shell.history.nothingForward",
      );
    if (place.kind === "closed")
      return message(
        place.zone === "left"
          ? "shell.history.closeLeft"
          : place.zone === "right"
            ? "shell.history.closeRight"
            : "shell.history.closeBottom",
      );
    return message(
      direction < 0 ? "shell.history.back" : "shell.history.forward",
      { place: place.title },
    );
  };
  /** The area under a press or a focus move; elsewhere (bars, dialogs) leaves the focused area alone. */
  const followNavigationFocus = (event: Event): void => {
    const target = event.target instanceof Element ? event.target : undefined;
    const zone = target?.closest("[data-zone]")?.getAttribute("data-zone");
    if (zone === "left" || zone === "right" || zone === "bottom")
      areaNavigation.focused.set(zone);
    else if (target?.closest(".canvas-pane"))
      areaNavigation.focused.set("tabs");
  };
  onMount(() => {
    shellEl.addEventListener("pointerdown", followNavigationFocus, true);
    shellEl.addEventListener("focusin", followNavigationFocus);
    onCleanup(() => {
      shellEl.removeEventListener("pointerdown", followNavigationFocus, true);
      shellEl.removeEventListener("focusin", followNavigationFocus);
    });
  });
  const unregisterNavigation = [
    app.frontendDoors.command("navigation.back", {
      get label() {
        return message("command.navigation.back");
      },
      run: () => {
        areaNavigation.go(-1);
      },
    }),
    app.frontendDoors.command("navigation.forward", {
      get label() {
        return message("command.navigation.forward");
      },
      run: () => {
        areaNavigation.go(1);
      },
    }),
  ];
  onCleanup(() => unregisterNavigation.forEach((dispose) => dispose()));
  const statusTrailingContributions = () => {
    hostUiTick();
    return app.hostUiContributions.list("status.trailing");
  };
  const tabTargets = useSignal(app.tabTargets);
  // DockLayout owns membership, order, active tab, and open state for all
  // three zones. ShellLayout owns their pixel sizes and bar visibility.
  const dockLayoutState = useSignal(app.dock.state);
  const activityBarVisible = useSignal(app.shell.activityBarVisible);
  // Desktop marks the bar with its platform. On macOS the logo sits at the top
  // of the left bar, and after the window buttons while that bar is hidden.
  const barPlatform = windowBarPlatform(() => shellEl);
  const logoInLeftBar = (): boolean =>
    barPlatform() === "darwin" && activityBarVisible();
  const statusBarVisible = useSignal(app.shell.statusBarVisible);
  const dockWidth = useSignal(app.shell.leftWidth);
  const railWidth = useSignal(app.shell.rightWidth);
  const bottomHeight = useSignal(app.shell.bottomHeight);
  // The in-flight resize drag's disposer: unmounting mid-drag must drop the
  // window listeners instead of leaving them until a stray pointerup.
  let endRegionResize: (() => void) | undefined;
  const beginResize =
    (region: ShellRegion, sign: 1 | -1) =>
    (down: PointerEvent): void => {
      endRegionResize?.();
      if (region === "left") app.shell.previewSize(region, renderedDockWidth());
      if (region === "right")
        app.shell.previewSize(region, renderedRailWidth());
      if (region === "bottom")
        app.shell.previewSize(region, renderedBottomHeight());
      endRegionResize = beginRegionResize(app.shell, region, down, sign, () =>
        maximumRegionSize(region),
      );
    };
  const resizeFromKeyboard =
    (region: ShellRegion) =>
    (value: number): void => {
      app.shell.previewSize(region, Math.min(maximumRegionSize(region), value));
      app.shell.commitSize(region);
    };
  onCleanup(() => endRegionResize?.());
  const logsDropped = useSignal(app.logsDropped);
  // Built-in browsable collections; sources are live (corpus re-read per
  // page), so one instance each for the app's lifetime is correct.
  const builtinLibrarySources = [
    workflowsSource(app),
    boardsSource(app),
    blueprintsSource(app),
    packsSource(app),
  ];
  const storedRuns = runsSource(app);
  const browserHistory = historySource(app);
  const libraryBoardsEnabled = createMemo(() => {
    settingsTick();
    return app.settings.get<boolean>("features.board.enabled");
  });
  const librarySources = createMemo(() =>
    builtinLibrarySources.filter(
      (source) => source.id !== "boards" || libraryBoardsEnabled(),
    ),
  );
  // The backend the library browses (the active tab's target). A memo so
  // the panel re-pages exactly when the resolved backend IDENTITY changes
  // (tab switch onto another backend, retarget, backend removal) - not on
  // every tab switch between same-backend tabs.
  const libraryOwner = createMemo((): string | undefined => {
    tabs();
    activeTabId();
    backends();
    backendsTick();
    return app.libraryBackend()?.id;
  });
  const libraryConnection = createMemo(() => {
    libraryOwner();
    return app.libraryBackend()?.connection;
  });
  const libraryStatus = createMemo(() => {
    const connection = libraryConnection();
    return connection ? useSignal(connection.status) : () => "disconnected";
  });
  const libraryReconnect = createMemo(
    (revision: number) =>
      libraryStatus()() === "connected" ? revision + 1 : revision,
    0,
  );
  const librarySchemaHash = createMemo(() => {
    backendsTick();
    return app.libraryBackend()?.registry.get()?.hash;
  });
  const [libraryChanges, setLibraryChanges] = createSolidSignal(0);
  createEffect(() => {
    const connection = libraryConnection();
    if (connection === undefined) return;
    onCleanup(
      connection.onLibraryChanged((kinds) => {
        if (kinds === undefined || kinds.some((kind) => kind !== "project"))
          setLibraryChanges((revision) => revision + 1);
      }),
    );
  });
  const [importTarget, setImportTarget] = createSolidSignal<{
    backend: Backend;
    project: string;
    kind: ProjectImportKind;
  }>();
  const blueprintImportKind = {
    get title() {
      return message("projectImport.blueprints.title");
    },
    icon: BlueprintIcon,
    label: "blueprint",
    get searchLabel() {
      return message("projectImport.blueprints.search");
    },
    emptyLabel: (project: string) =>
      message("projectImport.blueprints.empty", { project }),
  };
  const workflowImportKind = {
    get title() {
      return message("projectImport.workflows.title");
    },
    icon: Workflow,
    label: "workflow",
    get searchLabel() {
      return message("projectImport.workflows.search");
    },
    emptyLabel: (project: string) =>
      message("projectImport.workflows.empty", { project }),
  };
  const importProjects = createMemo(() => {
    const connection = libraryConnection();
    if (connection !== undefined) useSignal(connection.principalGeneration)();
    return createPageLoad<readonly LibraryProject[]>();
  });
  createEffect(() => {
    const connection = libraryConnection();
    const page = importProjects();
    libraryReconnect();
    if (connection === undefined) return;
    untrack(() => {
      void page.load(engineProjectsRead(connection), { loading: false });
    });
  });
  const hasImportProjects = createMemo(() => {
    const currentProject = activeProjectId();
    return (
      importProjects()
        .value()
        ?.some(
          (project) => !project.deleted && project.id !== currentProject,
        ) === true
    );
  });
  const openProjectImport = (kind: ProjectImportKind): void => {
    const backend = app.libraryBackend();
    if (backend?.protocol !== "dinkster") return;
    setImportTarget({ backend, project: activeProjectId(), kind });
    app.modalPanel.set("project-import");
  };
  const openBlueprintImport = () => openProjectImport(blueprintImportKind);
  const openWorkflowImport = () => openProjectImport(workflowImportKind);
  createEffect(() => {
    libraryOwner();
    backends();
    const target = importTarget();
    if (
      target &&
      (app.libraryBackend() !== target.backend ||
        !app.backends.get().includes(target.backend) ||
        activeProjectId() !== target.project)
    ) {
      if (app.modalPanel.get() === "project-import") app.modalPanel.set("");
      setImportTarget(undefined);
    }
  });
  onCleanup(
    app.frontendDoors.command("blueprint.importProject", {
      get label() {
        return message("projectImport.blueprints.title");
      },
      run: openBlueprintImport,
      enabled: () =>
        app.libraryBackend()?.protocol === "dinkster" && hasImportProjects(),
    }),
  );
  onCleanup(
    app.frontendDoors.command("workflow.importProject", {
      get label() {
        return message("projectImport.workflows.title");
      },
      run: openWorkflowImport,
      enabled: () =>
        app.libraryBackend()?.protocol === "dinkster" && hasImportProjects(),
    }),
  );
  // Re-page the open library when the corpus behind it moves: backends
  // (dis)connect/reload packs, executions arrive or change status, or the
  // library backend itself changes (remote sources now serve a different
  // backend's records - a stale mixed list must not linger).
  const boardsLibraryChanged = useSignal(app.boards.libraryChanged);
  const savedBlueprintsChanged = useSignal(app.savedBlueprintsTick);
  const libraryTick = (): number => {
    libraryReconnect();
    librarySchemaHash();
    libraryChanges();
    executions();
    libraryOwner();
    boardsLibraryChanged();
    savedBlueprintsChanged();
    return 0;
  };
  const activateLibraryEntry = (
    sourceId: string,
    entry: CollectionEntry,
  ): void => {
    if (sourceId === "boards") {
      if (
        !app.settings.get<boolean>("features.board.enabled") ||
        entry.owner === undefined
      )
        return;
      const backend = app.backends
        .get()
        .find(
          (candidate) =>
            candidate.id === entry.owner && candidate.protocol === "dinkster",
        );
      if (!backend) {
        app.reportProblems(GLOBAL_PROBLEMS_OWNER, [
          diag(
            "error",
            "validation",
            "library.ownerGone",
            "the machine this entry came from is no longer connected",
          ),
        ]);
        return;
      }
      const stillWanted = app.beginDocumentOpen();
      void app.boards
        .openSaved(entry.id, backend.baseUrl, stillWanted)
        .then((board) => {
          if (
            !stillWanted() ||
            !app.backends.get().includes(backend) ||
            !app.boards.entries.get().includes(board)
          )
            return;
          if (app.pages.open(`board:${board.id}`))
            setPanelOpen(app.panels, app.dock, "library", "left", false);
        })
        .catch((reason: unknown) => {
          if (stillWanted() && app.backends.get().includes(backend))
            app.reportProblems(GLOBAL_PROBLEMS_OWNER, [
              diag(
                "error",
                "validation",
                "board.openFailed",
                failureMessage(reason, "The board could not be opened."),
              ),
            ]);
        });
      return;
    }
    if (sourceId === "workflows") {
      if (entry.owner === undefined) return;
      void app.openFromLibrary(entry.id, entry.owner).then((ok) => {
        if (ok) setPanelOpen(app.panels, app.dock, "library", "left", false);
      });
      return;
    }
  };
  const libraryEntryAction = (
    sourceId: string,
    entry: CollectionEntry,
    actionId: string,
    value?: string,
  ): void | Promise<boolean | void> => {
    if (sourceId === "blueprints") {
      if (entry.owner === undefined) return Promise.resolve(false);
      if (actionId === "rename" && value !== undefined)
        void app.renameSavedBlueprint(entry.id, entry.owner, value);
      if (actionId === "remove")
        return app.removeSavedBlueprint(entry.id, entry.owner, entry.title);
      return;
    }
    // Remote entries carry the backend that served them (owner); every
    // action routes back to that owner, never to whatever backend is
    // current when the click lands.
    if (sourceId === "workflows" && actionId === "copy-link") {
      if (entry.owner === undefined) return;
      const backend = app.backends
        .get()
        .find((candidate) => candidate.id === entry.owner);
      return copyText(
        formatWorkflowDeepLink({
          projectId: activeProjectId(),
          workflowId: entry.id,
          ...(backend && backend.baseUrl !== ""
            ? { backendUrl: backend.baseUrl }
            : {}),
        }),
      );
    }
    if (sourceId !== "runs" || entry.owner === undefined) return;
    const runId = runIdOfEntry(entry);
    if (actionId === "delete") {
      // AppState reports deletion failures in Problems before rejecting.
      void app.deleteHistoryRun(runId, entry.owner).catch(() => {});
    }
    if (actionId === "open") void app.openRunWorkflow(runId, entry.owner);
    if (actionId === "resubmit")
      void app.resubmitRunWorkflow(runId, entry.owner);
  };
  const [clearing, setClearing] = createSolidSignal(false);
  const librarySourceAction = (
    sourceId: string,
    actionId: string,
    owner?: string,
  ): void => {
    if (
      sourceId !== "runs" ||
      actionId !== "clear" ||
      owner === undefined ||
      clearing()
    )
      return;
    setClearing(true);
    // The committed page supplies its owner; AppState reports failures in Problems.
    void app
      .clearRunHistory(owner)
      .catch(() => {})
      .finally(() => setClearing(false));
  };
  const multiBackend = () => backends().length > 1;

  // Pending close is validated by (id, DocumentSession): a same-id
  // replacement (import or collaboration adoption) installs a new session,
  // invalidating the user's discard decision, while editor-kind switches
  // replace the Tab object but keep the session and must not dismiss it.
  const [pendingClose, setPendingClose] = createSolidSignal<AppTab>();
  const pendingCloseStillCurrent = (pending: AppTab): boolean =>
    isPageTab(pending)
      ? shellTabs().includes(pending)
      : tabs().some(
          (tab) => tab.id === pending.id && tab.store === pending.store,
        );
  const isDirty = (tab: AppTab): boolean =>
    isPageTab(tab)
      ? app.pages.descriptor(tab.pageId)?.dirty?.() === true
      : dirtyTabs().has(tab.id);
  createEffect(() => {
    const pending = pendingClose();
    if (pending && !pendingCloseStillCurrent(pending))
      setPendingClose(undefined);
  });

  // One tab strip per editor group. Gesture and focus-restore logic
  // resolves the strip that owns an element through this registry.
  const stripElements = new Map<string, HTMLElement>();
  const stripContaining = (node: Node | null): HTMLElement | undefined => {
    if (!node) return undefined;
    for (const element of stripElements.values()) {
      if (element.isConnected && element.contains(node)) return element;
    }
    return undefined;
  };
  const requestTabClose = (tab: AppTab, restoreFocus: boolean): void => {
    const strip = stripContaining(document.activeElement);
    // Closing the global active tab: activate the successor the repaired
    // split layout keeps (next tab in the closing group, else the active
    // tab of the group inheriting focus) before the close, so AppState's
    // split-blind remaining[0] fallback never moves focus to another group.
    const successor =
      tab.id === activeTabId() ? closeSuccessor(tab.id) : undefined;
    if (successor !== undefined) app.activeTabId.set(successor);
    if (isPageTab(tab)) app.pages.close(tab.id);
    else app.requestCloseTab(tab.id, () => true);
    if (restoreFocus || strip !== undefined) {
      queueMicrotask(() => {
        const target = strip?.isConnected
          ? strip
          : [...stripElements.values()].find((element) => element.isConnected);
        target
          ?.querySelector<HTMLButtonElement>(
            '[role="tab"][aria-selected="true"]',
          )
          ?.focus({ preventScroll: true });
      });
    }
  };
  const closeTab = (tab: AppTab): void => {
    if (!isDirty(tab)) {
      requestTabClose(tab, false);
      return;
    }
    setPendingClose(tab);
  };

  const confirmPendingClose = (): void => {
    const pending = pendingClose();
    setPendingClose(undefined);
    if (!pending || !pendingCloseStillCurrent(pending)) return;
    requestTabClose(pending, true);
  };

  const [pendingCloseOthers, setPendingCloseOthers] =
    createSolidSignal<readonly AppTab[]>();
  const closeOthers = (tab: AppTab, groupTabs: readonly AppTab[]): void => {
    const others = groupTabs.filter((candidate) => candidate.id !== tab.id);
    if (others.some(isDirty)) {
      setPendingCloseOthers(others);
      return;
    }
    for (const other of others) requestTabClose(other, false);
  };
  const confirmCloseOthers = (): void => {
    const pending = pendingCloseOthers();
    setPendingCloseOthers(undefined);
    if (!pending || !pending.every(pendingCloseStillCurrent)) return;
    for (const tab of pending) requestTabClose(tab, false);
  };
  createEffect(() => {
    const pending = pendingCloseOthers();
    if (pending && !pending.every(pendingCloseStillCurrent))
      setPendingCloseOthers(undefined);
  });

  const activeTab = () =>
    props.projectOpening
      ? undefined
      : windowTabs().find(
          (t): t is Tab => !isPageTab(t) && t.id === activeTabId(),
        );
  const boundaryRemoval = useSignal(app.boundaryRemoval);
  const [boundaryStateTick, setBoundaryStateTick] = createSolidSignal(0);
  createEffect(() => {
    const tab = activeTab();
    if (!tab) return;
    let lastDoc = tab.store.doc;
    const bump = () => setBoundaryStateTick((tick) => tick + 1);
    const importedPackMetadataChanged = (
      prev: typeof lastDoc,
      next: typeof lastDoc,
    ): boolean => {
      if (
        prev.ext?.["importer.comfyWorkflow"] !==
        next.ext?.["importer.comfyWorkflow"]
      )
        return true;
      if (
        next.ext?.["importer.comfyWorkflow"] === undefined ||
        prev.graphs === next.graphs
      )
        return false;
      for (const [graphId, nextGraph] of Object.entries(next.graphs)) {
        const prevGraph = prev.graphs[graphId];
        if (
          prevGraph === undefined ||
          prevGraph === nextGraph ||
          prevGraph.nodes === nextGraph.nodes
        )
          continue;
        for (const [nodeId, nextNode] of Object.entries(nextGraph.nodes)) {
          const prevNode = prevGraph.nodes[nodeId];
          if (prevNode === undefined || prevNode === nextNode) continue;
          if (
            prevNode.virtual !== nextNode.virtual ||
            prevNode.ext?.["importer.comfyTranslation"] !==
              nextNode.ext?.["importer.comfyTranslation"]
          ) {
            return true;
          }
        }
      }
      return false;
    };
    const unsubDoc = tab.store.document.subscribe((next) => {
      const prev = lastDoc;
      lastDoc = next;
      if (prev === next) return;
      if (
        !sameProblemPlaces(prev, next) ||
        importedPackMetadataChanged(prev, next) ||
        app.missingRunAssetChanged(tab, prev, next)
      ) {
        bump();
      }
    });
    const unsubStack = tab.graphStack.subscribe(bump);
    onCleanup(() => {
      unsubDoc();
      unsubStack();
    });
  });
  const splitLayoutRaw = useSignal(app.editorSplits.layout);
  /**
   * The split layout actually rendered: the stored tree repaired against
   * this window's open tabs at the read boundary, with focus following the
   * app-global active tab (whichever group holds it is focused and shows
   * it). Tab open/close/restore code stays split-blind; this derivation
   * absorbs every membership change. Non-primary windows (pop-outs) always
   * render a single group.
   */
  const displayLayout = createMemo<EditorLayout>(() => {
    const ids = windowTabs().map((tab) => tab.id);
    if (managedContext().kind !== "primary")
      return singleGroupLayout(ids, activeTabId());
    let layout = repairEditorLayout(splitLayoutRaw(), ids);
    const active = activeTabId();
    if (active !== "") {
      const owner = layoutGroups(layout.root).find((group) =>
        group.tabIds.includes(active),
      );
      if (owner !== undefined)
        layout = setActiveTab(focusGroup(layout, owner.id), owner.id, active);
    }
    return layout;
  });
  /**
   * The tab that becomes active when the given tab closes, per the layout's
   * own repair semantics: repair the displayed layout against the remaining
   * tabs and take the focused group's active tab. Undefined when the layout
   * does not hold the tab or nothing remains.
   */
  const closeSuccessor = (closingId: string): string | undefined => {
    const layout = displayLayout();
    if (
      !layoutGroups(layout.root).some((group) =>
        group.tabIds.includes(closingId),
      )
    )
      return undefined;
    const remaining = windowTabs()
      .map((tab) => tab.id)
      .filter((id) => id !== closingId);
    const repaired = repairEditorLayout(layout, remaining);
    const focused = findGroup(repaired, repaired.focusedGroupId);
    return focused === undefined || focused.activeTabId === ""
      ? undefined
      : focused.activeTabId;
  };
  /**
   * Commit a split gesture: rebase the mutation on the displayed (repaired)
   * layout, persist, and align the global active tab with the focused
   * group so shell chrome (panels, topbar, commands) follows focus.
   */
  const updateSplitLayout = (
    mutate: (layout: EditorLayout) => EditorLayout,
  ): void => {
    if (managedContext().kind !== "primary") return;
    const next = mutate(displayLayout());
    app.editorSplits.layout.set(next);
    const focused = findGroup(next, next.focusedGroupId);
    if (
      focused !== undefined &&
      focused.activeTabId !== "" &&
      focused.activeTabId !== app.activeTabId.get()
    ) {
      app.activeTabId.set(focused.activeTabId);
    }
  };
  const splitPanelDomId = (groupId: string): string =>
    `editor-panel-${groupId}`;
  const openBrowserPopout = (params: Record<string, string>): void => {
    const url = new URL(window.location.href);
    // Pop-outs stay in this window's project so they join the same tab authority.
    url.search = new URLSearchParams(
      activeProjectId() === DEFAULT_PROJECT_ID
        ? params
        : { ...params, [PROJECT_URL_PARAM]: activeProjectId() },
    ).toString();
    window.open(url, params["dinksterWindow"], "popup,width=1200,height=800");
  };
  /** Moves a workflow, or a viewer tab, to a window of its own. */
  const popOutWorkflow = (
    tab: AppTab,
    screenX?: number,
    screenY?: number,
  ): void => {
    app.flushPersistTabs();
    const desktop = desktopBridge();
    if (desktop) {
      void desktop.openWorkflowWindow(tab.id, screenX, screenY);
      return;
    }
    openBrowserPopout({
      dinksterWindow: `browser-${tab.id}`,
      dinksterWindowKind: "workflow",
      dinksterWorkflow: tab.id,
    });
  };
  const [tabDrag, setTabDrag] = createSolidSignal<
    | {
        readonly tabId: string;
        readonly title: string;
        readonly icon: LucideIcon;
        readonly sourceGroupId: string;
        readonly x: number;
        readonly y: number;
        readonly width: number;
        /** Reorder preview; set only while the pointer rides the source strip. */
        readonly order: readonly string[] | undefined;
        readonly insertionIndex: number | undefined;
        /** Pane drop target (split or move) under the pointer. */
        readonly dropTarget: SplitDropTarget | undefined;
        /** Another group's strip the pointer is over. */
        readonly targetStripId: string | undefined;
        readonly targetStripIndex: number | undefined;
        /** True when releasing here would do nothing (refused split, pop-out unavailable). */
        readonly refused: boolean;
      }
    | undefined
  >(undefined);
  let disposeTabDrag: (() => void) | undefined;
  let tabDragPointerId: number | undefined;
  /**
   * Reordering the tab list moves the focused tab button in the DOM, and
   * insertBefore blurs it; re-focus so keyboard state survives the reflow.
   */
  const restoreTabFocusAfter = (mutate: () => void): void => {
    const focused = document.activeElement;
    mutate();
    if (
      focused instanceof HTMLElement &&
      document.activeElement !== focused &&
      focused.isConnected &&
      stripContaining(focused) !== undefined
    )
      focused.focus({ preventScroll: true });
  };
  let suppressTabClick: string | undefined;
  let suppressTabClickTimer: ReturnType<typeof setTimeout> | undefined;
  const activateTab = (
    event: MouseEvent,
    id: string,
    groupId: string,
  ): void => {
    if (suppressTabClick === id || tabDragPointerId !== undefined) {
      event.preventDefault();
      suppressTabClick = undefined;
      return;
    }
    updateSplitLayout((layout) =>
      focusGroup(setActiveTab(layout, groupId, id), groupId),
    );
    // Non-primary windows have no persisted layout; set the global active
    // tab directly there (updateSplitLayout is a no-op outside primary).
    app.activeTabId.set(id);
  };
  // Geometry of the center editor region. Pane and divider rects derive
  // from the layout tree and the region's observed pixel size, so every
  // pane is real laid-out DOM (App View's container-width breakpoints see
  // true widths).
  let regionElement: HTMLElement | undefined;
  let regionObserver: ResizeObserver | undefined;
  const [regionSize, setRegionSize] = createSolidSignal({
    width: 0,
    height: 0,
  });
  const setRegionElement = (element: HTMLElement): void => {
    regionElement = element;
    regionObserver?.disconnect();
    regionObserver = new ResizeObserver(() => {
      setRegionSize({
        width: element.clientWidth,
        height: element.clientHeight,
      });
    });
    regionObserver.observe(element);
    setRegionSize({ width: element.clientWidth, height: element.clientHeight });
  };
  onCleanup(() => regionObserver?.disconnect());
  /** Uncommitted divider ratio while a resize drag is in flight. */
  const [dividerPreview, setDividerPreview] = createSolidSignal<{
    readonly path: SplitPath;
    readonly ratio: number;
  }>();
  const previewedRoot = () => {
    const preview = dividerPreview();
    const layout = displayLayout();
    return preview !== undefined
      ? setSplitRatioAt(layout, preview.path, preview.ratio).root
      : layout.root;
  };
  const regionRects = createMemo(() =>
    computeSplitRects(previewedRoot(), {
      x: 0,
      y: 0,
      width: regionSize().width,
      height: regionSize().height,
    }),
  );
  // Rects are applied as percentages of the measured region so a region
  // resize (a dock panel opening, a window resize) reflows the panes in the
  // same layout pass instead of one frame later when the ResizeObserver
  // delivers the new size.
  const rectStyle = (rect: SplitRect) => {
    const size = regionSize();
    const pct = (value: number, total: number) =>
      total > 0 ? `${(value / total) * 100}%` : "0px";
    return {
      left: pct(rect.x, size.width),
      top: pct(rect.y, size.height),
      width: pct(rect.width, size.width),
      height: pct(rect.height, size.height),
    };
  };
  const dropPreviewRect = (): SplitRect | undefined => {
    const target = tabDrag()?.dropTarget;
    if (target === undefined) return undefined;
    const pane = regionRects().groups.find(
      (group) => group.id === target.groupId,
    );
    return pane !== undefined
      ? splitDropPreviewRect(pane.rect, target.zone)
      : undefined;
  };
  // Stable per-group render entries so <For> keeps pane DOM (and the live
  // editors inside) mounted across layout changes.
  let paneEntriesPrev: readonly { readonly id: string }[] = [];
  const paneList = createMemo(() => {
    if (props.projectOpening) return [];
    const ids = layoutGroups(displayLayout().root).map((group) => group.id);
    const next = ids.map(
      (id) => paneEntriesPrev.find((entry) => entry.id === id) ?? { id },
    );
    paneEntriesPrev = next;
    return next;
  });
  const beginDividerDrag = (
    divider: SplitDividerRect,
    down: PointerEvent & { currentTarget: HTMLDivElement },
  ): void => {
    if (down.button !== 0 || regionElement === undefined) return;
    down.preventDefault();
    positionResizeGrip(down);
    down.currentTarget.setPointerCapture(down.pointerId);
    const region = regionElement.getBoundingClientRect();
    // The divider's area (its split node's box) is fixed for the whole
    // drag: only this split's own ratio changes.
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== down.pointerId) return;
      setDividerPreview({
        path: divider.path,
        ratio: splitRatioAtPointer(
          divider,
          event.clientX - region.left,
          event.clientY - region.top,
        ),
      });
    };
    const stop =
      (commit: boolean) =>
      (event: PointerEvent): void => {
        if (event.pointerId !== down.pointerId) return;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", commitStop);
        window.removeEventListener("pointercancel", cancelStop);
        const preview = dividerPreview();
        setDividerPreview(undefined);
        if (commit && preview !== undefined) {
          updateSplitLayout((layout) =>
            setSplitRatioAt(layout, preview.path, preview.ratio),
          );
        }
      };
    const commitStop = stop(true);
    const cancelStop = stop(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", commitStop);
    window.addEventListener("pointercancel", cancelStop);
  };
  const onDividerKeyDown = (
    divider: SplitDividerRect,
    event: KeyboardEvent,
  ): void => {
    const horizontal = divider.direction === "row";
    const decrease = horizontal ? "ArrowLeft" : "ArrowUp";
    const increase = horizontal ? "ArrowRight" : "ArrowDown";
    if (event.key !== decrease && event.key !== increase) return;
    event.preventDefault();
    const delta = event.key === increase ? 0.02 : -0.02;
    updateSplitLayout((layout) =>
      setSplitRatioAt(layout, divider.path, divider.ratio + delta),
    );
  };
  const beginTabDrag = (
    tab: AppTab,
    down: PointerEvent,
    groupId: string,
  ): void => {
    if (down.button !== 0) return;
    tooltips.hide();
    const strip = stripElements.get(groupId);
    if (strip === undefined) return;
    const pointerId = down.pointerId;
    if (tabDragPointerDisposition(tabDragPointerId, pointerId) !== "start") {
      down.preventDefault();
      down.stopPropagation();
      return;
    }
    if ((down.target as Element | null)?.closest(".tab-close")) return;
    // Feedback parts the row. Hit-testing uses the unshifted centers, adjusted
    // for scrolling, rather than measuring its own insertion gap.
    const stripSlots = new Map(
      [...stripElements.values()].map((element) => {
        const row = element.querySelector<HTMLElement>(".workflow-tablist")!;
        const left = element.getBoundingClientRect().left;
        const slots = [...element.querySelectorAll<HTMLElement>(".tab")].map(
          (item) => {
            const rect = item.getBoundingClientRect();
            return {
              id: item.dataset["tabId"]!,
              left: rect.left - left + row.scrollLeft,
              right: rect.right - left + row.scrollLeft,
            };
          },
        );
        return [element, { row, slots }] as const;
      }),
    );
    const sourceSlot = stripSlots
      .get(strip)!
      .slots.find((slot) => slot.id === tab.id)!;
    const width = sourceSlot.right - sourceSlot.left;
    const slotsFor = (element: HTMLElement): readonly TabDragSlot[] => {
      const snapshot = stripSlots.get(element)!;
      const offset =
        element.getBoundingClientRect().left - snapshot.row.scrollLeft;
      return snapshot.slots.map((slot) => ({
        id: slot.id,
        left: slot.left + offset,
        right: slot.right + offset,
      }));
    };
    tabDragPointerId = pointerId;
    let drag = beginTabDragModel(pointerId, tab.id, down.clientX);
    let captured = false;
    let disposed = false;
    let paneTarget: SplitDropTarget | undefined;
    let stripTarget:
      | { readonly groupId: string; readonly index: number }
      | undefined;
    let overSourceStrip = true;
    const within = (rect: DOMRect, x: number, y: number, pad = 0): boolean =>
      x >= rect.left - pad &&
      x <= rect.right + pad &&
      y >= rect.top - pad &&
      y <= rect.bottom + pad;
    const stripInsertionIndex = (
      element: HTMLElement,
      clientX: number,
    ): number =>
      slotsFor(element).filter(
        (slot) => clientX >= (slot.left + slot.right) / 2,
      ).length;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      strip.removeEventListener("lostpointercapture", lostCapture);
      if (captured && strip.hasPointerCapture(pointerId))
        strip.releasePointerCapture(pointerId);
      if (tabDragPointerId === pointerId) tabDragPointerId = undefined;
      if (disposeTabDrag === dispose) disposeTabDrag = undefined;
    };
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      const wasStarted = drag.started;
      const elements = Array.from(strip.querySelectorAll<HTMLElement>(".tab"));
      const currentOrder = elements.map((element) => element.dataset["tabId"]!);
      drag = moveTabDragModel(
        drag,
        event.pointerId,
        event.clientX,
        currentOrder,
        slotsFor(strip),
      );
      if (!drag.started) return;
      if (!wasStarted && !captured) {
        try {
          strip.setPointerCapture(pointerId);
          captured = true;
          strip.addEventListener("lostpointercapture", lostCapture);
        } catch {
          // The window listeners still own the gesture when capture is not
          // available (for example, a synthetic pointer in a test host).
        }
      }
      event.preventDefault();
      // Resolve what the pointer is over: the source strip (reorder),
      // another group's strip (append/insert there), a pane edge or body
      // (split or move), or nothing useful.
      paneTarget = undefined;
      stripTarget = undefined;
      let refused = false;
      overSourceStrip = within(
        strip.getBoundingClientRect(),
        event.clientX,
        event.clientY,
        24,
      );
      if (!overSourceStrip) {
        for (const [gid, element] of stripElements) {
          if (
            gid === groupId ||
            !element.isConnected ||
            !stripSlots.has(element)
          )
            continue;
          if (
            within(
              element.getBoundingClientRect(),
              event.clientX,
              event.clientY,
              8,
            )
          ) {
            stripTarget = {
              groupId: gid,
              index: stripInsertionIndex(element, event.clientX),
            };
            break;
          }
        }
        if (stripTarget === undefined && regionElement !== undefined) {
          const region = regionElement.getBoundingClientRect();
          if (within(region, event.clientX, event.clientY)) {
            const target = splitDropTargetAt(
              regionRects(),
              event.clientX - region.left,
              event.clientY - region.top,
            );
            if (target !== undefined) {
              const layout = displayLayout();
              if (splitDropNextLayout(layout, target, tab.id) !== layout)
                paneTarget = target;
              else refused = true;
            }
          } else {
            // Outside the region entirely: release pops the tab out, which
            // only primary windows support, for workflows and viewer tabs.
            refused =
              managedContext().kind !== "primary" ||
              (isPageTab(tab) && !isViewerTab(tab));
          }
        }
      }
      const preview = drag.preview!;
      restoreTabFocusAfter(() =>
        setTabDrag({
          tabId: tab.id,
          title: tab.title,
          icon: workflowTabIcon(tab, !isPageTab(tab) && isReadOnlyTab(tab)),
          sourceGroupId: groupId,
          x: event.clientX,
          y: event.clientY,
          width,
          order: overSourceStrip ? preview.order : undefined,
          insertionIndex: overSourceStrip ? preview.insertionIndex : undefined,
          dropTarget: paneTarget,
          targetStripId: stripTarget?.groupId,
          targetStripIndex: stripTarget?.index,
          refused,
        }),
      );
    };
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      const action = tabDragReleaseAction(drag);
      const started = drag.started;
      const preview = drag.preview;
      const overSource = overSourceStrip;
      const pane = paneTarget;
      const stripDrop = stripTarget;
      const region = regionElement?.getBoundingClientRect();
      const outsideRegion =
        region === undefined ||
        !within(region, event.clientX, event.clientY, 24);
      dispose();
      restoreTabFocusAfter(() => {
        setTabDrag(undefined);
        if (action === "commit" && stripDrop !== undefined) {
          updateSplitLayout((layout) =>
            moveTabToGroup(layout, tab.id, stripDrop.groupId, stripDrop.index),
          );
        } else if (action === "commit" && pane !== undefined) {
          updateSplitLayout((layout) =>
            splitDropNextLayout(layout, pane, tab.id),
          );
        } else if (
          started &&
          outsideRegion &&
          !overSource &&
          managedContext().kind === "primary" &&
          (!isPageTab(tab) || isViewerTab(tab))
        ) {
          popOutWorkflow(tab, event.screenX, event.screenY);
        } else if (action === "commit" && overSource && preview !== undefined) {
          app.pages.setTabs(applySubsetOrder(shellTabs(), preview.order));
          updateSplitLayout((layout) =>
            setGroupTabOrder(layout, groupId, preview.order),
          );
        }
      });
      if (action === "click") return;
      suppressClick(tab.id);
    };
    const suppressClick = (id: string): void => {
      suppressTabClick = id;
      if (suppressTabClickTimer !== undefined)
        clearTimeout(suppressTabClickTimer);
      suppressTabClickTimer = setTimeout(() => {
        suppressTabClick = undefined;
      }, 0);
    };
    const cancel = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      dispose();
      restoreTabFocusAfter(() => setTabDrag(undefined));
      if (drag.started) suppressClick(tab.id);
    };
    const lostCapture = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      captured = false;
      drag = rollbackTabDragModel(drag, event.pointerId);
      window.removeEventListener("pointermove", move);
      strip.removeEventListener("lostpointercapture", lostCapture);
      restoreTabFocusAfter(() => setTabDrag(undefined));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    disposeTabDrag = dispose;
  };
  onCleanup(() => {
    disposeTabDrag?.();
    if (suppressTabClickTimer !== undefined)
      clearTimeout(suppressTabClickTimer);
  });
  // Frozen tabs show their OWN execution; live tabs show their overlay
  // binding (pinned run when pinned, else the lineage's latest).
  const activeExecution = (): ExecutionState | undefined => {
    executions();
    overlayPins();
    const tab = activeTab();
    return tab ? app.executionForTab(tab) : undefined;
  };
  const [runScope, setRunScope] = createSolidSignal("workflow");
  const [selectedRunKey, setSelectedRunKey] = createSolidSignal<string>();
  const [selectedStoredRun, setSelectedStoredRun] =
    createSolidSignal<ExecutionState>();
  createEffect(() => {
    activeTabId();
    setSelectedRunKey(undefined);
    setSelectedStoredRun(undefined);
  });
  const selectedRun = (): ExecutionState | undefined =>
    selectedRunKey() === undefined
      ? activeExecution()
      : (executions().get(selectedRunKey()!) ??
        (selectedStoredRun()?.key === selectedRunKey()
          ? selectedStoredRun()
          : undefined));
  const hiddenHistoryExecutions = useSignal(app.hiddenHistoryExecutions);
  const workflowExecutions = (): readonly ExecutionState[] => {
    executions();
    const tab = activeTab();
    return tab
      ? app
          .executionsForTab(tab)
          .filter((execution) => !hiddenHistoryExecutions().has(execution.key))
      : [];
  };

  /** The live tab an execution's lineage belongs to, if it is open. */
  const liveTabOf = (exec: ExecutionState): Tab | undefined => {
    tabs();
    const lineage = exec.artifact?.snapshot.lineage;
    return lineage ? app.liveTabFor(lineage) : undefined;
  };

  /**
   * How this row relates to its live tab's overlay: 'pinned' when explicitly
   * pinned, 'latest' when it is what follow-latest resolves to, undefined
   * when another run overlays that tab (or no live tab is open).
   */
  const overlayRoleOf = (
    exec: ExecutionState,
  ): "pinned" | "latest" | undefined => {
    executions();
    overlayPins();
    const live = liveTabOf(exec);
    if (!live) return undefined;
    const shown = app.executionForTab(live);
    if (!shown || executionKey(shown.ref) !== executionKey(exec.ref))
      return undefined;
    return app.overlayModeForTab(live);
  };

  /**
   * Executions grouped per backend, in backends order (removed backends'
   * leftover runs trail in a "(disconnected)" group). Single-backend: one
   * unlabeled group - none of the multi-backend chrome renders.
   */
  const executionGroups = (): {
    backend?: Backend;
    id: string;
    execs: ExecutionState[];
  }[] => {
    backendsTick();
    const byConnection = new Map<string, ExecutionState[]>();
    for (const exec of workflowExecutions()) {
      const list = byConnection.get(exec.ref.connection) ?? [];
      list.push(exec);
      byConnection.set(exec.ref.connection, list);
    }
    const groups: { backend?: Backend; id: string; execs: ExecutionState[] }[] =
      [];
    for (const backend of backends()) {
      const execs = byConnection.get(backend.id);
      byConnection.delete(backend.id);
      if (execs || backends().length === 1)
        groups.push({ backend, id: backend.id, execs: execs ?? [] });
    }
    for (const [id, execs] of byConnection) groups.push({ id, execs });
    return groups;
  };

  // Per-backend status/registry live in each Backend's OWN core signals;
  // backendsTick is the one Solid-tracked signal that covers them all.
  const statusOf = (b: Backend) => {
    backendsTick();
    return backendConnectionStatus(b);
  };
  const schemaCountOf = (b: Backend): number | undefined => {
    backendsTick();
    return b.registry.get()?.schemas.size;
  };
  const [setupEditors, setSetupEditors] = createSolidSignal<
    ReadonlyMap<object, { backend: string; status: SetupStatus }>
  >(new Map());
  const setupStatus = () =>
    [...setupEditors().values()].find(
      (editor) => editor.backend === activeBackend().baseUrl,
    )?.status;
  const engineGate = (tab: Tab) => {
    backendsTick();
    const backend = app.backendForTab(tab);
    if (
      [...setupEditors().values()].some(
        (editor) => editor.backend === backend.baseUrl,
      )
    )
      return undefined;
    const sup = backend.supervisor.get();
    return sup && sup.state !== "ready" ? sup : undefined;
  };

  // The backend the ACTIVE tab works against (frozen: its execution's;
  // live: its target). Footer status/schema counts follow the active tab.
  const activeBackend = (): Backend => {
    backends();
    backendsTick();
    tabTargets();
    const tab = activeTab();
    const board = app.boards.entries
      .get()
      .find((entry) => `page:board:${entry.id}` === activeTabId());
    return board
      ? (backends().find((backend) => backend.baseUrl === board.baseUrl) ??
          backends()[0]!)
      : tab
        ? app.backendForTab(tab)
        : backends()[0]!;
  };

  const servicesKind = (): "qa" | "custom" | undefined => {
    backendsTick();
    const name = activeBackend().registry.get()?.server?.services?.name;
    return name === "qa" || name === "custom" ? name : undefined;
  };
  const servicesLabel = (): string | undefined => {
    const name = servicesKind();
    return name === "qa"
      ? message("shell.services.qa")
      : name === "custom"
        ? message("shell.services.custom")
        : undefined;
  };
  const ServicesBadge = () => (
    <Show when={servicesLabel()}>
      {(label) => (
        <span class="services-badge" data-testid="services-badge">
          {label()}
        </span>
      )}
    </Show>
  );

  const cancelling = useSignal(app.cancellingExecutions);
  // A run is named by the workflow it was queued under, so renaming its tab later leaves the run's row alone.
  const runName = (execution: ExecutionState): string =>
    execution.workflowName ?? app.tabTitleFor(execution.ref);
  const executionFacts = (execution: ExecutionState): ChosenRunFact[] => {
    const nodes = Object.values(execution.nodes);
    const progress =
      execution.status === "running" ? executionProgress(execution) : undefined;
    const attribution = runAttributionLabel(execution.submittedBy ?? {});
    backendsTick();
    const backend =
      backends().length > 1
        ? app.backendFor(execution.ref.connection)
        : undefined;
    return [
      ...(execution.startedAt === undefined
        ? []
        : [
            {
              label: message("runs.chosen.started"),
              text: formatCollectionDate(execution.startedAt),
            },
          ]),
      ...(execution.startedAt === undefined || execution.endedAt === undefined
        ? []
        : [
            {
              label: message("runs.chosen.took"),
              text: tookText((execution.endedAt - execution.startedAt) / 1000),
            },
          ]),
      ...(progress === undefined
        ? []
        : [
            {
              label: message("runs.chosen.nodes"),
              text: message("runs.chosen.nodesProgress", {
                done: progress.finished,
                total: progress.total,
              }),
            },
          ]),
      ...(execution.status === "completed" && nodes.length > 0
        ? [
            {
              label: message("runs.chosen.nodes"),
              text: message("runs.chosen.nodesText", {
                ran: nodes.filter((node) => node.state === "done").length,
                cached: nodes.filter((node) => node.state === "cached").length,
              }),
            },
          ]
        : []),
      ...(execution.artifact?.scope.kind === "partial"
        ? [
            {
              label: message("runs.chosen.scope"),
              text: message("runs.chosen.partial"),
            },
          ]
        : []),
      ...(backend === undefined
        ? []
        : [{ label: message("runs.chosen.backend"), text: backend.label }]),
      ...(attribution === undefined
        ? []
        : [{ label: message("runs.chosen.submittedBy"), text: attribution }]),
    ];
  };
  const ExecutionRow = (p: {
    exec: ExecutionState;
    all: readonly ExecutionState[];
  }) => {
    const live = () => liveTabOf(p.exec);
    const pending = createMemo(() => runIsPending(p.exec));
    // A finished run shows its outputs while it is the chosen run; a running or
    // queued one only once its name is pressed, so the list stays one line each.
    const selected = () =>
      selectedRunKey() === p.exec.key ||
      (selectedRunKey() === undefined &&
        !runIsPending(p.exec) &&
        selectedRun()?.key === p.exec.key);
    const [detailsOpen, setDetailsOpen] = createSolidSignal(false);
    // No button goes beside a finished run's menu here, so the menu sits at the end of the title line.
    const [menuMount, setMenuMount] = createSolidSignal<HTMLElement>();
    const reason = (): string | undefined =>
      p.exec.status === "error"
        ? p.exec.errors.map((error) => error.message).join(" ") || undefined
        : undefined;
    const copyDetails = () => copyText(JSON.stringify(p.exec, null, 2));
    const pin = () => {
      const tab = live();
      if (!tab) return;
      if (overlayRoleOf(p.exec) === "pinned") app.followLatestExecution(tab.id);
      else app.pinExecutionOverlay(tab.id, p.exec.ref);
    };
    return (
      <RunRow
        entry={p.exec}
        name={runName(p.exec)}
        workflow={runName(p.exec)}
        statusInNote
        all={p.all}
        testId="execution-row"
        nodeTitle={runtimeNodeTitle}
        unconfirmed={app.store.isUnconfirmed(p.exec.ref)}
        cancelling={cancelling().has(executionKey(p.exec.ref))}
        onCancel={() => {
          void app.cancelExecution(p.exec.ref);
        }}
        onOpen={() => {
          void app.openExecutionView(p.exec.ref);
        }}
        thumbnail={
          <Show when={!pending()}>
            <ExecutionSquare
              execution={p.exec}
              assetUrl={(digest) =>
                app.assetUrlForExecution(p.exec.ref, digest)
              }
              values={(backendsTick(), app.valuesForExecution(p.exec.ref))}
            />
          </Show>
        }
        selected={selected()}
        lineEnd={
          <Show when={selected() && !runIsPending(p.exec)}>
            <span class="run-row-menu" ref={setMenuMount} />
          </Show>
        }
        onSelect={() =>
          setSelectedRunKey(
            selected() && selectedRunKey() === p.exec.key
              ? undefined
              : p.exec.key,
          )
        }
      >
        <Show when={selected()}>
          <StoppedRepeats execution={p.exec} />
          <Outputs
            app={app}
            execution={p.exec}
            chosen={
              <Show
                when={pending()}
                fallback={
                  <ChosenRun
                    name={runName(p.exec)}
                    reason={reason()}
                    facts={executionFacts(p.exec)}
                    detailsOpen={detailsOpen()}
                    onDetails={setDetailsOpen}
                    pinned={overlayRoleOf(p.exec) === "pinned"}
                    onPin={live() ? pin : undefined}
                    menuMount={menuMount()}
                    onCopyDetails={copyDetails}
                  />
                }
              >
                <ProductDisclosure
                  surface="runs"
                  title={message("runs.details")}
                  open={detailsOpen()}
                  onClick={(event) => event.stopPropagation()}
                  onToggle={(open) => setDetailsOpen(open)}
                >
                  <RunDetails
                    facts={executionFacts(p.exec)}
                    pinned={overlayRoleOf(p.exec) === "pinned"}
                    onPin={live() ? pin : undefined}
                    onCopyDetails={copyDetails}
                  />
                </ProductDisclosure>
              </Show>
            }
          />
        </Show>
      </RunRow>
    );
  };

  const RunList = (p: {
    runs: readonly ExecutionState[];
    all: readonly ExecutionState[];
  }) => (
    <For each={p.runs.map((run) => run.key)}>
      {(key) => (
        <Show when={executions().get(key)}>
          {(execution) => <ExecutionRow exec={execution()} all={p.all} />}
        </Show>
      )}
    </For>
  );

  // ---- Shell panels ------------------------------------------------------
  // Surfaces are registered descriptors; the sidebar, dock, and rail render
  // from the registry, so moving a surface is a descriptor change, not a
  // JSX rewrite. Bodies stay local components so they can close over App
  // state.
  const newBoardAvailable = (): boolean => {
    settingsTick();
    backendsTick();
    const command = app.commands.get("board.new");
    return command !== undefined && command.enabled?.() !== false;
  };
  const newBoardFromLibrary = (): void => {
    void Promise.resolve(app.commands.get("board.new")?.run()).then(() =>
      setPanelOpen(app.panels, app.dock, "library", "left", false),
    );
  };
  let librarySourceId: string | undefined;
  const LibraryBody = () => {
    onCleanup(() => app.blueprintLibraryRequest.set(undefined));
    return (
      <LibraryPanel
        sources={librarySources()}
        initialSourceId={librarySourceId}
        onSourceChange={(id) => {
          librarySourceId = id;
        }}
        blueprintsFocus={blueprintLibraryRequest()}
        onImportBlueprints={
          hasImportProjects() ? openBlueprintImport : undefined
        }
        onImportWorkflows={hasImportProjects() ? openWorkflowImport : undefined}
        onNewBoard={newBoardAvailable() ? newBoardFromLibrary : undefined}
        backend={() => {
          const backend = activeBackend();
          return {
            label: backend.label,
            protocol: backend.protocol,
            status: statusOf(backend),
          };
        }}
        refreshTick={libraryTick}
        catalogRecovery={
          activeBackend().registry.get()?.schemas.size === 0 ? (
            <Show when={activeBackend()} keyed>
              {(backend) => <NodeCatalogRecovery app={app} backend={backend} />}
            </Show>
          ) : undefined
        }
        onActivate={activateLibraryEntry}
        onAction={libraryEntryAction}
      />
    );
  };
  const [storageFocus, setStorageFocus] = createSolidSignal<{
    readonly id: string;
    readonly hiddenModels?: boolean;
    readonly modelLocationId?: string;
    readonly addModelFolder?: boolean;
  }>();
  const openStorage = (backend = activeBackend()): void => {
    setStorageFocus({ id: backend.id });
    app.modalPanel.set("");
    setPanelOpen(app.panels, app.dock, "storage", "left", true);
  };
  const storageRequest = useSignal(app.storageOpenRequest);
  createEffect(() => {
    const request = storageRequest();
    if (request === undefined) return;
    const backend = backends().find((backend) => backend.id === request.id);
    if (backend !== undefined) {
      openStorage(backend);
      setStorageFocus(request);
    }
    app.storageOpenRequest.set(undefined);
  });
  const openBackendSettings = (backend: Backend): void => {
    app.openSettings({ category: `backend:${backend.id}`, id: "" });
  };
  const unregisterStorageCommand = app.frontendDoors.command("storage.open", {
    get label() {
      return message("storagePanel.title");
    },
    run: () => openStorage(),
  });
  onCleanup(unregisterStorageCommand);
  const [assetsBackendId, setAssetsBackendId] = createSolidSignal<string>();
  const [assetsMountFocus, setAssetsMountFocus] = createSolidSignal<{
    readonly mountId: string;
  }>();
  const [assetsModelsFocus, setAssetsModelsFocus] = createSolidSignal<{
    readonly modelLocationId: string;
  }>();
  const activeAssetsBackendId = createMemo(() => activeBackend().id);
  createEffect(() => {
    activeAssetsBackendId();
    setAssetsBackendId(undefined);
    setAssetsMountFocus(undefined);
    setAssetsModelsFocus(undefined);
  });
  let assetsKindId: string | undefined;
  const AssetsPanelBody = () => {
    onCleanup(() => setAssetsModelsFocus(undefined));
    return (
      <Show
        when={
          backends().find((backend) => backend.id === assetsBackendId()) ??
          activeBackend()
        }
        keyed
      >
        {(backend) => {
          const project = activeProjectId();
          return backend.protocol === "dinkster" ? (
            <AssetsBody
              connection={backend.connection}
              backendId={String(backend.id)}
              baseUrl={backend.baseUrl}
              backendLabel={backend.label}
              initialKindId={assetsKindId}
              onKindChange={(id) => {
                assetsKindId = id;
              }}
              mountFocus={assetsMountFocus()}
              modelsFocus={assetsModelsFocus()}
              onOpenStorage={() => openStorage(backend)}
              onAddModelFolder={() => {
                openStorage(backend);
                setStorageFocus({ id: backend.id, addModelFolder: true });
              }}
              modelDownloads={app.modelDownloadJobsFor(backend, project)}
              onModelDownload={(job) => {
                const requirement = {
                  name: job.name,
                  kind: job.kind,
                  ...(job.digest === undefined
                    ? {}
                    : {
                        asset: {
                          digest: job.digest,
                          name: job.name,
                          size: job.size,
                          mediaType: "application/octet-stream",
                          virtualPath: job.file,
                        },
                      }),
                };
                app.openModelDownloads(
                  backend,
                  [{ ...requirement, source: job.source }],
                  {
                    focusedModel: requirement,
                    stillCurrent: () =>
                      backends().includes(backend) &&
                      activeProjectId() === project,
                  },
                );
              }}
            />
          ) : (
            <ProductEmptyState
              title={message("shell.backend.assetsRequireNative")}
            />
          );
        }}
      </Show>
    );
  };
  /**
   * Best-effort display title for a runtime node id: resolve through compile
   * provenance (region iteration suffixes and inner path segments included)
   * to the document node and use its title. Falls back to the raw runtime id
   * (foreign runs, unresolvable occurrences).
   */
  const runtimeNodeTitle = (
    exec: ExecutionState,
    runtimeId: string,
  ): string => {
    const identity = documentIdentityOf(
      runtimeId,
      exec.artifact?.provenance.toSource,
    );
    const tab = liveTabOf(exec) ?? activeTab();
    const doc = exec.artifact?.snapshot ?? tab?.store.doc;
    if (identity === undefined || tab === undefined || doc === undefined)
      return runtimeId;
    const resolved = resolveNodeOccurrence(doc, identity.occurrence);
    const node =
      resolved === undefined
        ? undefined
        : doc.graphs[resolved.graphId]?.nodes[resolved.nodeId];
    if (node === undefined) return runtimeId;
    const registry = app.registryForTab(tab);
    const name =
      node.title ||
      (registry
        ? documentResolver(doc, registry.resolve)(node.type)?.displayName
        : undefined);
    return name !== undefined && name !== "" && name !== runtimeId
      ? name
      : runtimeId;
  };
  /** Focus a log row's node on canvas through the diagnostic focus path. */
  const focusRuntimeNode = (exec: ExecutionState, runtimeId: string): void => {
    const identity = documentIdentityOf(
      runtimeId,
      exec.artifact?.provenance.toSource,
    );
    if (identity === undefined) return;
    activateProblem(
      app,
      diag(
        "info",
        "runtime",
        "execution-log.focus",
        "focus node from execution log",
        {
          anchor: { execution: exec.ref, occurrence: identity.occurrence },
        },
      ),
    );
  };
  const StoppedRepeats = (p: { execution: ExecutionState }) => (
    <For each={stoppedRepeats(p.execution)}>
      {(repeat) => (
        <ProductButton
          variant="ghost"
          size="compact"
          onClick={async (event) => {
            event.stopPropagation();
            app.selectRegionIteration(
              p.execution,
              repeat.runtimeId,
              repeat.index,
            );
            if (await app.openExecutionView(p.execution.ref))
              focusRuntimeNode(p.execution, repeat.runtimeId);
          }}
        >
          {message("repeatHistory.stopped", {
            name:
              runtimeNodeTitle(p.execution, repeat.runtimeId) ===
              repeat.runtimeId
                ? message("canvas.hover.region.repeatTitle")
                : runtimeNodeTitle(p.execution, repeat.runtimeId),
            index: repeat.index + 1,
            count: repeat.count,
          })}
        </ProductButton>
      )}
    </For>
  );
  const executionLogFocus = useSignal(app.executionLogFocus);
  const [resourcesBackend, setResourcesBackend] = createSolidSignal<{
    readonly id: string;
  }>();
  const [backendsFocus, setBackendsFocus] = createSolidSignal<{
    readonly id: string;
  }>();
  const [appLogRequest, setAppLogRequest] = createSolidSignal<number>();
  const LogsBody = () => (
    <LogPanel
      entries={logs}
      appScopeRequest={appLogRequest}
      dropped={logsDropped}
      onClear={() => app.clearLogs()}
      executions={() => {
        executions();
        return app.executionList();
      }}
      active={selectedRun}
      nodeTitle={runtimeNodeTitle}
      onFocusNode={focusRuntimeNode}
      {...(props.shell === undefined
        ? {}
        : {
            onShowProjects: () => {
              app.flushPersistTabs(true);
              props.shell?.showProjects();
            },
          })}
      canFocusNode={(exec, id) => {
        const tab = liveTabOf(exec);
        const identity = documentIdentityOf(
          id,
          exec.artifact?.provenance.toSource,
        );
        return (
          tab !== undefined &&
          identity !== undefined &&
          resolveNodeOccurrence(tab.store.doc, identity.occurrence) !==
            undefined
        );
      }}
      filterRequest={executionLogFocus}
      onFilterApplied={(token) => app.consumeExecutionLogFocus(token)}
    />
  );
  const selectionContext = useSelectionContext(app);
  createEffect(() => {
    const view = selectionContext();
    backendsTick();
    const context = view?.context;
    const nodeId =
      context?.kind === "widget"
        ? context.nodeId
        : context?.kind === "node" && context.nodeIds.length === 1
          ? context.nodeIds[0]
          : undefined;
    const node =
      nodeId === undefined
        ? undefined
        : view?.doc.graphs[view.graphId]?.nodes[nodeId];
    const schema =
      node === undefined || view === undefined
        ? undefined
        : app.registryForTab(view.tab)?.resolve(node.type);
    const backend =
      view === undefined ? undefined : app.backendForTab(view.tab);
    const target =
      schema?.hasDocs === true &&
      schema.pack !== undefined &&
      backend?.protocol === "dinkster"
        ? { backendId: backend.id, pack: schema.pack, nodeType: schema.type }
        : undefined;
    const previous = app.nodeHelpRequest.get();
    if (
      previous?.backendId !== target?.backendId ||
      previous?.pack !== target?.pack ||
      previous?.nodeType !== target?.nodeType
    ) {
      app.nodeHelpRequest.set(target);
    }
  });
  const storedExecution = (
    entry: CollectionEntry,
  ): ExecutionState | undefined => {
    executions();
    return app
      .executionList()
      .find((execution) =>
        entry.owner === undefined
          ? execution.key === entry.id
          : execution.ref.connection === entry.owner &&
            execution.jobRef === runIdOfEntry(entry),
      );
  };
  const StoredRun = (p: {
    entry: CollectionEntry;
    selected: () => boolean;
  }) => {
    const [loaded, setLoaded] = createSolidSignal<{
      execution: ExecutionState;
      values: DinksterValuesClient;
    }>();
    const [loadError, setLoadError] = createSolidSignal<string>();
    const [loading, setLoading] = createSolidSignal(false);
    const [settled, setSettled] = createSolidSignal(false);
    let requested = false;
    let alive = true;
    let unsubscribe: (() => void) | undefined;
    onCleanup(() => {
      alive = false;
      unsubscribe?.();
    });
    const load = async (): Promise<void> => {
      const entry = p.entry;
      const backend = app.backends
        .get()
        .find((candidate) => candidate.id === entry.owner);
      if (backend?.protocol !== "dinkster") return;
      const project = activeProjectId();
      let connectionChanged = false;
      unsubscribe = backend.connection.status.subscribe(() => {
        connectionChanged = true;
      });
      const current = () =>
        alive &&
        !connectionChanged &&
        p.entry.id === entry.id &&
        p.entry.owner === entry.owner &&
        activeProjectId() === project &&
        app.backends.get().includes(backend);
      setLoading(true);
      try {
        const runId = runIdOfEntry(entry);
        const run = await backend.connection.getHistoryRun(
          runId,
          LIBRARY_SCOPE,
        );
        if (!current()) return;
        if (
          run === undefined ||
          run.scope !== LIBRARY_SCOPE ||
          (run.jobRef ?? run.runId) !== runId
        )
          throw new Error("Stored run is no longer available");
        const job = await backend.connection.fetchHistoryJob(run);
        if (!current()) return;
        if (job === undefined) {
          // An interrupted run never finished, so the engine kept no outputs to load; its reason line says so.
          if (run.state === "interrupted") return;
          throw new Error("Retained outputs are no longer available");
        }
        if (job.state === "queued" || job.state === "running")
          throw new Error("Stored run is no longer terminal");
        const rawOutputs = job.outputs;
        if (
          rawOutputs !== undefined &&
          (typeof rawOutputs !== "object" ||
            rawOutputs === null ||
            Array.isArray(rawOutputs) ||
            !Object.values(rawOutputs).every(
              (outputs) =>
                typeof outputs === "object" &&
                outputs !== null &&
                !Array.isArray(outputs),
            ))
        ) {
          throw new Error("Stored run outputs are malformed");
        }
        const execution: ExecutionState = {
          ref: { connection: backend.id, prompt: asPromptId(run.jobId) },
          key: JSON.stringify([backend.id, run.clientId, run.jobId, runId]),
          status: run.state === "failed" ? "error" : run.state,
          nodes: nodeStatesFromDinksterJob(job),
          blockedNodes: {},
          expandedNodes: {},
          regions: {},
          outputs: (rawOutputs as ExecutionState["outputs"]) ?? {},
          artifacts: job.artifacts ?? [],
          artifactsHydrated: true,
          previews: {},
          activities: [],
          logs: [],
          logsDropped: 0,
          errors:
            run.error?.message === undefined
              ? []
              : [diag("error", "runtime", "history.failed", run.error.message)],
          jobRef: runId,
          ...(run.sourceDocument === undefined
            ? {}
            : { sourceDocument: run.sourceDocument }),
          ...(run.workflowName === undefined
            ? {}
            : { workflowName: run.workflowName }),
          queuedAt: run.submittedAt * 1000,
          endedAt: run.finishedAt * 1000,
        };
        const values = backend.connection.historyValues(run);
        setLoaded({ execution, values });
      } catch (error) {
        if (alive)
          setLoadError(failureMessage(error, message("runs.loadError")));
      } finally {
        if (alive) {
          setLoading(false);
          setSettled(true);
        }
      }
    };
    createEffect(() => {
      if (!p.selected()) return;
      const known = storedExecution(p.entry);
      const inspected = loaded()?.execution;
      setSelectedStoredRun(known === undefined ? inspected : undefined);
      setSelectedRunKey(known?.key ?? inspected?.key ?? p.entry.id);
      if (known === undefined && !requested) {
        requested = true;
        void load();
      }
    });
    const thumbnail = () => {
      backendsTick();
      const asset = historyRunOfEntry(p.entry)?.thumbnail;
      const backend = app.backends
        .get()
        .find((candidate) => candidate.id === p.entry.owner);
      return asset !== undefined && backend?.protocol === "dinkster"
        ? {
            url: backend.connection.assetUrl(asset.digest),
            mediaType: asset.mediaType,
          }
        : undefined;
    };
    const known = () => storedExecution(p.entry);
    const record = () => historyRunOfEntry(p.entry);
    const storedStatus = (): ExecutionStatus => {
      const state = record()?.state;
      return state === undefined
        ? (known()?.status ?? "completed")
        : state === "failed"
          ? "error"
          : state;
    };
    // The square counts and shows what the run made, so a stored run loads its job once it scrolls into view.
    let square!: HTMLSpanElement;
    onMount(() => {
      if (typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        if (storedExecution(p.entry) === undefined && !requested) {
          requested = true;
          void load();
        }
      });
      observer.observe(square);
      onCleanup(() => observer.disconnect());
    });
    const now = useNow();
    const note = () => {
      const execution = known();
      const run = record();
      const status =
        run === undefined
          ? execution?.status
          : run.state === "failed"
            ? "error"
            : run.state;
      // Durable records count seconds; the store counts milliseconds.
      const ended =
        run === undefined ? execution?.endedAt : run.finishedAt * 1000;
      if (ended === undefined) return p.entry.subtitle;
      // Runs of one workflow are told apart by their age; the job id stays in the opened run.
      const grouped = p.entry.children?.length ?? 0;
      const parts = [
        ...(status === undefined ? [] : [executionStatusLabel(status)]),
        runAge(ended, now()),
        ...(grouped > 1
          ? [message("runs.row.grouped", { count: grouped })]
          : []),
      ];
      return parts.join(", ");
    };
    const [detailsOpen, setDetailsOpen] = createSolidSignal(false);
    const facts = (): ChosenRunFact[] => {
      const run = record();
      if (run === undefined) {
        const execution = known();
        return execution === undefined ? [] : executionFacts(execution);
      }
      const attribution = runAttributionLabel({
        principalId: run.principalId,
        kind: run.principalKind,
      });
      return [
        ...(run.startedAt === undefined
          ? []
          : [
              {
                label: message("runs.chosen.started"),
                text: formatCollectionDate(run.startedAt * 1000),
              },
            ]),
        ...(run.startedAt === undefined
          ? []
          : [
              {
                label: message("runs.chosen.took"),
                text: tookText(run.finishedAt - run.startedAt),
              },
            ]),
        ...(run.state === "completed"
          ? [
              {
                label: message("runs.chosen.nodes"),
                text: message("runs.chosen.nodesText", {
                  ran: run.executed,
                  cached: run.cached,
                }),
              },
            ]
          : []),
        ...(known()?.artifact?.scope.kind === "partial"
          ? [
              {
                label: message("runs.chosen.scope"),
                text: message("runs.chosen.partial"),
              },
            ]
          : []),
        ...(backends().length > 1
          ? [
              {
                label: message("runs.chosen.backend"),
                text:
                  backends().find((backend) => backend.id === p.entry.owner)
                    ?.label ?? message("runs.outputs.backendDisconnected"),
              },
            ]
          : []),
        ...(attribution === undefined
          ? []
          : [{ label: message("runs.chosen.submittedBy"), text: attribution }]),
      ];
    };
    // An interrupted run says when the engine stopped; a failed one says why.
    const reason = (): string | undefined => {
      const run = record();
      if (run?.state === "interrupted")
        return message(
          run.error?.["phase"] === "running"
            ? "runs.chosen.wasRunning"
            : "runs.chosen.neverStarted",
        );
      return run?.state === "failed" ? run.error?.message : undefined;
    };
    const act = (actionId: "resubmit" | "open" | "delete") => () =>
      libraryEntryAction("runs", p.entry, actionId);
    const [menuMount, setMenuMount] = createSolidSignal<HTMLElement>();
    const chosen = () => (
      <ChosenRun
        name={known() ? runName(known()!) : p.entry.title}
        reason={reason()}
        facts={facts()}
        detailsOpen={detailsOpen()}
        onDetails={setDetailsOpen}
        pinned={known() !== undefined && overlayRoleOf(known()!) === "pinned"}
        onPin={
          known() !== undefined && liveTabOf(known()!) !== undefined
            ? () => {
                const execution = known();
                const tab =
                  execution === undefined ? undefined : liveTabOf(execution);
                if (execution === undefined || tab === undefined) return;
                if (overlayRoleOf(execution) === "pinned")
                  app.followLatestExecution(tab.id);
                else app.pinExecutionOverlay(tab.id, execution.ref);
              }
            : undefined
        }
        onRunAgain={
          record()?.state === "interrupted" &&
          record()?.sourceDocument !== undefined
            ? act("resubmit")
            : undefined
        }
        onOpenWorkflow={
          record()?.sourceDocument !== undefined ? act("open") : undefined
        }
        menuMount={menuMount()}
        onCopyDetails={async () => {
          if (p.entry.diagnostics !== undefined)
            await copyText(p.entry.diagnostics);
        }}
        onDelete={act("delete")}
      />
    );
    return (
      <div class="runs-stored-row" data-job={record()?.jobId ?? p.entry.id}>
        <div class="run-row-line">
          <span class="run-row-thumbnail" ref={square}>
            <Show
              when={known() ?? loaded()?.execution}
              fallback={
                <Show when={thumbnail() !== undefined || settled()}>
                  <RunSquare
                    picture={thumbnail()}
                    icon={runStatusIcon(storedStatus())}
                    status={storedStatus()}
                  />
                </Show>
              }
            >
              {(execution) => (
                <ExecutionSquare
                  execution={execution()}
                  assetUrl={(digest) =>
                    app.assetUrlForExecution(execution().ref, digest)
                  }
                  values={
                    known() === undefined
                      ? loaded()?.values
                      : (backendsTick(),
                        app.valuesForExecution(execution().ref))
                  }
                />
              )}
            </Show>
          </span>
          <span class="run-row-text">
            <span class="run-row-name">
              {known() ? runName(known()!) : p.entry.title}
            </span>
            <span class="run-row-note">{note()}</span>
          </span>
          <Show when={known()?.artifact && known()}>
            {(execution) => (
              <ExecutionOpenButton
                entry={execution()}
                title={p.entry.title}
                onOpen={() => {
                  void app.openExecutionView(execution().ref);
                }}
              />
            )}
          </Show>
          <Show when={p.selected()}>
            <span class="run-row-menu" ref={setMenuMount} />
          </Show>
        </div>
        <Show when={p.selected()}>
          <Show when={loading()}>
            <p role="status">{message("runs.loading")}</p>
          </Show>
          <Show when={loadError()}>
            {(error) => (
              <p
                role="status"
                data-tooltip-label={error()}
                data-tooltip-visible-label
              >
                {error()}
              </p>
            )}
          </Show>
          <Show when={known() ?? loaded()?.execution}>
            {(execution) => <StoppedRepeats execution={execution()} />}
          </Show>
          <Show
            when={known()}
            fallback={
              <Show when={loaded()} fallback={chosen()}>
                {(source) => (
                  <Outputs
                    app={app}
                    execution={source().execution}
                    source={source()}
                    chosen={chosen()}
                  />
                )}
              </Show>
            }
          >
            {(execution) => (
              <Outputs app={app} execution={execution()} chosen={chosen()} />
            )}
          </Show>
        </Show>
      </div>
    );
  };
  const allWorkflowActivity = () => {
    executions();
    return executionActivity(app.executionList());
  };
  // Without a workflow, show all runs and retain the person's choice for its return.
  const shownRunScope = () =>
    props.projectOpening || activeTab() ? runScope() : "all";
  /** The runs the panel's scope covers: this workflow's, or every workflow's. */
  const scopedRuns = (): readonly ExecutionState[] => {
    executions();
    return shownRunScope() === "all"
      ? app.executionList()
      : workflowExecutions();
  };
  const runningRuns = () =>
    scopedRuns().filter((execution) => execution.status === "running");
  const queuedRuns = () => {
    const all = app.executionList();
    return scopedRuns()
      .filter((execution) => execution.status === "queued")
      .sort((a, b) => (placeInLine(a, all) ?? 0) - (placeInLine(b, all) ?? 0));
  };
  const RunsPanel = () => (
    <div class="rail-panel-body runs-panel" data-testid="runs-panel">
      <Show when={props.projectOpening || activeTab()}>
        <div data-testid="runs-scope" data-selected-id={shownRunScope()}>
          <ProductSegmented
            label={message("runs.scope")}
            value={shownRunScope()}
            options={(["workflow", "all"] as const).map((scope) => ({
              value: scope,
              label: message(`runs.scope.${scope}`),
              disabled: props.projectOpening
                ? message("collection.state.loading")
                : undefined,
            }))}
            onChange={(scope) => setRunScope(scope)}
          />
        </div>
      </Show>
      <Show
        when={!props.projectOpening}
        fallback={
          <ProductEmptyState
            tone="loading"
            title={message("collection.state.loading")}
          />
        }
      >
        <Show when={runningRuns().length > 0}>
          <RunSection
            title={message("runs.section.running", {
              count: runningRuns().length,
            })}
            testId="runs-running"
          >
            <RunList runs={runningRuns()} all={app.executionList()} />
          </RunSection>
        </Show>
        <Show when={queuedRuns().length > 0}>
          <RunSection
            title={message("runs.section.queued", {
              count: queuedRuns().length,
            })}
            testId="runs-queued"
          >
            <RunList runs={queuedRuns()} all={app.executionList()} />
          </RunSection>
        </Show>
        <Show
          when={shownRunScope() === "workflow"}
          fallback={
            <>
              <CollectionPanel
                sources={[
                  activeBackend().protocol === "dinkster"
                    ? storedRuns
                    : browserHistory,
                ]}
                listOnly
                populatedTitle={message("runs.section.finished")}
                refreshTick={libraryTick}
                searchLabel={message("runs.search")}
                renderState={(state) =>
                  state.kind === "empty" ? (
                    <Show
                      when={
                        runningRuns().length === 0 && queuedRuns().length === 0
                      }
                    >
                      <ProductEmptyState title={message("runs.stored.empty")} />
                    </Show>
                  ) : undefined
                }
                entryContent={(entry, selected) => (
                  <StoredRun entry={entry()} selected={selected} />
                )}
                onAction={libraryEntryAction}
                sourceActions={[
                  {
                    sourceId: "runs",
                    id: "clear",
                    label: message("runs.clear.action"),
                  },
                ]}
                onSourceAction={librarySourceAction}
              />
            </>
          }
        >
          <Show
            when={workflowExecutions().length > 0}
            fallback={<ProductEmptyState title={message("runs.empty")} />}
          >
            <Show
              when={workflowExecutions().some(
                (execution) => !runIsPending(execution),
              )}
            >
              <RunSection
                title={message("runs.section.finished")}
                testId="runs-finished"
              >
                <For each={executionGroups().map((group) => group.id)}>
                  {(id) => (
                    <Show
                      when={executionGroups().find((group) => group.id === id)}
                    >
                      {(group) => (
                        <div
                          class="backend-group"
                          role="list"
                          aria-label={
                            group().backend?.label ??
                            `${id} removed machine executions`
                          }
                        >
                          <Show
                            when={
                              multiBackend() || group().backend === undefined
                            }
                          >
                            <h3
                              class="backend-group-title"
                              classList={{
                                disconnected: group().backend === undefined,
                              }}
                              data-testid="backend-group"
                              data-connection={id}
                              role={
                                group().backend === undefined
                                  ? "status"
                                  : undefined
                              }
                            >
                              {group().backend?.label ??
                                `${id} - machine removed or disconnected`}
                            </h3>
                          </Show>
                          <RunList
                            runs={group().execs.filter(
                              (execution) => !runIsPending(execution),
                            )}
                            all={app.executionList()}
                          />
                        </div>
                      )}
                    </Show>
                  )}
                </For>
              </RunSection>
            </Show>
          </Show>
        </Show>
      </Show>
    </div>
  );
  const problemFixesChanged = useSignal(app.problemFixes.changed);
  const extensionsChanged = useSignal(app.extensionRevision);
  const [problemLookupTick, setProblemLookupTick] = createSolidSignal(0);
  createEffect(() => {
    backendsTick();
    const tab = activeTab();
    if (tab !== undefined)
      onCleanup(
        app
          .backendForTab(tab)
          .lookupGeneration.subscribe(() =>
            setProblemLookupTick((tick) => tick + 1),
          ),
      );
  });
  // The indicator always counts the full list, regardless of the selection filter.
  const problemDiagnostics = createMemo((): readonly Diagnostic[] => {
    boundaryStateTick();
    backendsTick();
    settingsTick();
    problemFixesChanged();
    problemLookupTick();
    extensionsChanged();
    locale();
    const tab = activeTab();
    const execution = activeExecution();
    const owned = visibleProblems(problems(), new Set([activeTabId()]));
    const others = [
      ...owned,
      ...app.extensions
        .packs()
        .flatMap((pack) => pack.diagnostics)
        .filter(
          (diagnostic) =>
            !owned.some(
              (problem) =>
                problem.code === diagnostic.code &&
                problem.message === diagnostic.message,
            ),
        ),
      ...(tab?.execution ? (execution?.artifact?.diagnostics ?? []) : []),
      ...(execution === undefined
        ? []
        : executionProblemDiagnostics(execution)),
    ];
    const diagnostics = uniqueProblemDiagnostics(
      [...withoutPassedOnDefaults(solveDiagnostics(), others), ...others],
      tab?.store.doc,
    );
    if (tab === undefined || isReadOnlyTab(tab)) return diagnostics;
    const managed = app.problemFixes.diagnostics(tab);
    return [
      ...diagnostics.filter(
        (diagnostic) =>
          diagnostic.code !== "automatic.numberOutsideLimits" &&
          !(
            diagnostic.code === "node.rule.failed" &&
            managed.some(
              (problem) =>
                problem.code === diagnostic.code &&
                problem.data?.["rule"] === diagnostic.data?.["rule"] &&
                problem.refs?.[0]?.graphId === diagnostic.refs?.[0]?.graphId &&
                problem.refs?.[0]?.nodeId === diagnostic.refs?.[0]?.nodeId &&
                (diagnostic.anchor?.occurrence === undefined ||
                  JSON.stringify(problem.anchor?.occurrence) ===
                    JSON.stringify(diagnostic.anchor.occurrence)),
            )
          ),
      ),
      ...managed,
    ];
  });
  const problemFixActions: ProblemFixActions = {
    forProblem: (diagnostic) => {
      problemFixesChanged();
      settingsTick();
      const tab = activeTab();
      if (tab === undefined) return undefined;
      const fix = app.problemFixes.forProblem(tab, diagnostic);
      if (fix === undefined) return undefined;
      return {
        label: problemFixLabel(fix, message),
        icon: problemFixIcon(fix),
        labels: problemFixLabels(fix, message),
        message: problemFixMessage(fix),
        description: problemFixDescription(fix),
        intent:
          fix.offered.kind === "import-join" && fix.state === "offered"
            ? "remove"
            : undefined,
        disabled: fix.state === "storing",
        run: () => {
          if (fix.state === "stale") app.problemFixes.recheck(tab, fix.key);
          else if (
            fix.offered.kind === "save-targets" &&
            !fix.offered.defaultReady
          )
            openStorage(fix.offered.backend);
          else return app.problemFixes.apply(tab, [fix]);
        },
      };
    },
    all: (diagnostics) => {
      const tab = activeTab();
      if (tab === undefined || diagnostics.length === 0) return undefined;
      const fixes = diagnostics
        .flatMap((diagnostic) => {
          const fix = app.problemFixes.forProblem(tab, diagnostic);
          return fix === undefined ? [] : [fix];
        })
        .sort((left, right) =>
          left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
        );
      if (
        fixes.length !== diagnostics.length ||
        fixes.some(
          (fix) => fix.state === "stale" || !problemFixIsImmediate(fix),
        )
      )
        return undefined;
      const storing = fixes.some((fix) => fix.state === "storing");
      return {
        label: message(storing ? "problemFix.storing" : "problemFix.fixAll"),
        icon: Check,
        labels: [message("problemFix.fixAll"), message("problemFix.storing")],
        disabled: storing,
        run: () => app.problemFixes.apply(tab, fixes, { noWait: true }),
      };
    },
  };
  const importedNodes = () => {
    boundaryStateTick();
    backendsTick();
    const tab = activeTab();
    if (
      tab === undefined ||
      isReadOnlyTab(tab) ||
      tab.store.doc.ext?.["importer.comfyWorkflow"] === undefined
    )
      return [];
    const registry = app.registryForTab(tab);
    return resolveImportedNodePacks(
      tab.store.doc,
      registry?.resolve ?? (() => undefined),
      registry?.packs,
    );
  };
  // The rail, its tab, the status bar and the toasts all read this badge; grouping walks the whole document, so it
  // runs once per change and readers rerun only when the badge itself changes.
  const problemsIndicator = createMemo(
    (): PanelIndicator | undefined => {
      const review = projectNeedsReview();
      const projectPacks =
        review !== undefined &&
        isProjectBackend(review.backend.baseUrl, review.project.id)
          ? review.changes
          : [];
      const list = problemDiagnostics().filter(
        (diagnostic) =>
          diagnostic.severity !== "info" &&
          !(diagnostic.code === "project.needs" && projectPacks.length > 0),
      );
      const tab = activeTab();
      const lines =
        tab === undefined
          ? list.map((diagnostic) => ({ kind: problemKindOf(diagnostic) }))
          : groupNodeProblems(
              list,
              tab.store.doc,
              currentGraphId(tab),
              viewInstancePath(tab),
            ).flatMap(
              (group) =>
                group.members?.flatMap((member) => member.lines) ?? group.lines,
            );
      const missingPackCount = new Set([
        ...importedNodes()
          .filter((node) => node.status === "installable")
          .map((node) => node.pack),
        ...projectPacks.map((change) => change.pack),
      ]).size;
      if (lines.length === 0 && missingPackCount === 0) return undefined;
      const severity = lines.some((line) => line.kind === "error")
        ? "error"
        : "warning";
      const count = lines.length + missingPackCount;
      return {
        count,
        severity,
        label: message("shell.status.problems", { count, severity }),
      };
    },
    undefined,
    {
      equals: (a, b) =>
        a?.count === b?.count &&
        a?.severity === b?.severity &&
        a?.label === b?.label,
    },
  );
  const registerBuiltinPanel = (
    descriptor: import("./panels.js").PanelDescriptor,
  ): (() => void) => app.frontendDoors.panel(descriptor.id, descriptor);
  let settingsView: SettingsViewState | undefined;
  const SettingsContent = (props: { modal?: boolean }) => (
    <SettingsDialog
      autofocusSearch={props.modal}
      onClose={() => {
        if (props.modal) app.modalPanel.set("");
      }}
      initialView={settingsView}
      onViewChange={(view) => {
        settingsView = view;
      }}
      settings={app.settings}
      commands={app.commands}
      keybindings={app.keybindings}
      request={settingsRequest()}
      onRequestConsumed={() => app.settingsOpenRequest.set(undefined)}
      storageConnection={activeBackend().connection}
      backends={backends()}
      onOpenStorage={() => {
        app.modalPanel.set("");
        openStorage();
      }}
      accountMachinesUrl={
        account.status()?.signedIn ? account.status()?.machinesUrl : undefined
      }
      machines={(() => {
        const backend = activeBackend();
        return {
          connection: backend.connection,
          onTrusted: (machine: string) => app.machineTrusted(backend, machine),
        };
      })()}
      packSettings={
        "fetchPackSettings" in app.connection
          ? {
              client: app.connection,
              packs: () =>
                [...(defaultRegistry()?.packs ?? [])]
                  .filter(([, info]) => info.settings === true)
                  .map(([id, info]) => ({ id, displayName: info.displayName })),
            }
          : undefined
      }
    />
  );
  const unregisterPanels = [
    registerBuiltinPanel({
      id: "library",
      get title() {
        return message("shell.panel.library.title");
      },
      icon: Library,
      get description() {
        return message("shell.panel.library.description");
      },
      get ariaLabel() {
        return message("shell.panel.library.ariaLabel");
      },
      placement: "dock",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 10,
      toggleTestId: "library-toggle",
      component: LibraryBody,
    }),
    registerBuiltinPanel({
      id: "assets",
      get title() {
        return message("shell.panel.assets.title");
      },
      icon: Images,
      get description() {
        return message("shell.panel.assets.description");
      },
      get ariaLabel() {
        return message("shell.panel.assets.title");
      },
      placement: "dock",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 15,
      toggleTestId: "assets-toggle",
      component: AssetsPanelBody,
    }),
    registerBuiltinPanel({
      id: "logs",
      get title() {
        return message("shell.panel.log.title");
      },
      icon: ScrollText,
      get description() {
        return message("shell.panel.log.description");
      },
      get ariaLabel() {
        return message("shell.panel.log.title");
      },
      placement: "bottom",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 20,
      toggleTestId: "logs-toggle",
      component: LogsBody,
    }),
    registerBuiltinPanel({
      id: "storage",
      get title() {
        return message("storagePanel.title");
      },
      icon: FolderOpen,
      get description() {
        return message("storagePanel.description");
      },
      get ariaLabel() {
        return message("storagePanel.title");
      },
      placement: "dock",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 29,
      toggleTestId: "storage-sidebar-toggle",
      component: (context) => (
        <StoragePanel
          app={app}
          focusBackend={storageFocus()}
          activeBackend={activeBackend}
          visible={
            context.placement === "floating" ||
            context.placement === "window" ||
            DOCK_ZONE_IDS.some(
              (zone) => zoneOpen(zone) && zoneHasActive(zone, "storage"),
            )
          }
          onOpenModels={(backend, modelLocationId) => {
            setAssetsBackendId(backend.id);
            setAssetsMountFocus(undefined);
            setAssetsModelsFocus({ modelLocationId });
            app.modalPanel.set("");
            setPanelOpen(app.panels, app.dock, "assets", "left", true);
          }}
          onOpenAssets={(backend, mountId) => {
            setAssetsBackendId(backend.id);
            setAssetsMountFocus(
              mountId === undefined ? undefined : { mountId },
            );
            setPanelOpen(app.panels, app.dock, "assets", "left", true);
          }}
        />
      ),
    }),
    registerBuiltinPanel({
      id: "backends",
      get title() {
        return message("shell.panel.backends.title");
      },
      icon: Server,
      get description() {
        return message("shell.panel.backends.description");
      },
      get ariaLabel() {
        return message("shell.panel.backends.title");
      },
      placement: "dock",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 30,
      toggleTestId: "backends-sidebar-toggle",
      component: () => (
        <BackendsPanel
          app={app}
          activeBackendId={activeBackend().id}
          focusBackend={backendsFocus()}
          onOpenStorage={openStorage}
          onOpenSettings={openBackendSettings}
          onOpenResources={(backend) => {
            setResourcesBackend({ id: backend.id });
            setPanelOpen(app.panels, app.dock, "memory", "left", true);
          }}
        />
      ),
    }),
    registerBuiltinPanel({
      id: "memory",
      get title() {
        return message("shell.panel.memory.title");
      },
      icon: Database,
      get description() {
        return message("shell.panel.memory.description");
      },
      get ariaLabel() {
        return message("shell.panel.memory.ariaLabel");
      },
      placement: "dock",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 35,
      toggleTestId: "memory-sidebar-toggle",
      component: () => (
        <ResourcesPanel
          backends={backends()}
          activeBackendId={activeBackend().id}
          focusBackend={resourcesBackend()}
        />
      ),
    }),
    registerBuiltinPanel({
      id: "runs",
      get title() {
        return message("shell.panel.runs.title");
      },
      placement: "rail",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 10,
      component: RunsPanel,
    }),
    registerBuiltinPanel({
      id: "extensions",
      get title() {
        return message("shell.panel.extensions.title");
      },
      icon: Blocks,
      placement: "dock",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 20,
      toggleTestId: "extensions-toggle",
      component: () => (
        <ExtensionsPanel
          host={app.extensions}
          showProblem={(diagnostic) => app.showProblem(diagnostic)}
        />
      ),
    }),
    registerBuiltinPanel({
      id: "boundary",
      get title() {
        return message("shell.panel.boundary.title");
      },
      placement: "rail",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 40,
      when: () => {
        boundaryStateTick();
        const tab = activeTab();
        return (
          tab !== undefined &&
          (currentGraphId(tab) !== tab.store.doc.root ||
            boundaryRemoval()?.tabId === tab.id)
        );
      },
      component: () => <BoundaryPanel app={app} />,
    }),
    registerBuiltinPanel({
      id: "node-help",
      get title() {
        locale();
        return t("nodeHelp.panel.title");
      },
      get description() {
        locale();
        return t("nodeHelp.panel.description");
      },
      get ariaLabel() {
        locale();
        return t("nodeHelp.panel.ariaLabel");
      },
      placement: "rail",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 30,
      component: () => <NodeHelpPanel app={app} locale={locale().tag} />,
    }),
    registerBuiltinPanel({
      id: "problems",
      get title() {
        return message("shell.panel.problems.title");
      },
      placement: "rail",
      allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
      order: 20,
      indicator: problemsIndicator,
      component: () => (
        <ProblemsPanel
          app={app}
          diagnostics={problemDiagnostics}
          fixes={problemFixActions}
          importedNodes={importedNodes}
          compatSkips={() => activeBackend().compatSkips.get()}
          packInferenceUnavailable={() =>
            activeBackend().packInferenceUnavailable.get()
          }
        />
      ),
    }),
    app.pages.register({
      id: "settings",
      get title() {
        return message("shell.panel.settings.title");
      },
      icon: SlidersHorizontal,
      component: () => <SettingsContent />,
    }),
    registerBuiltinPanel({
      id: "settings",
      get title() {
        return message("shell.panel.settings.title");
      },
      placement: "modal",
      allowedPlacements: ["modal"],
      order: 19,
      component: () => <SettingsContent modal />,
    }),
    registerBuiltinPanel({
      id: "project-import",
      get title() {
        return importTarget()?.kind.title ?? "";
      },
      placement: "modal",
      allowedPlacements: ["modal"],
      order: 18,
      component: () => (
        <Show when={importTarget()} keyed>
          {(target) => (
            <ProjectImportDialog
              connection={target.backend.connection}
              project={target.project}
              kind={target.kind}
              onCopy={(record) =>
                app.copyProjectLibraryRecord(
                  record,
                  target.backend.id,
                  target.project,
                  target.kind.label,
                )
              }
            />
          )}
        </Show>
      ),
    }),
    registerBuiltinPanel({
      id: "subgraph-definitions",
      get title() {
        return message("shell.panel.subgraphDefinitions.title");
      },
      get description() {
        return message("shell.panel.subgraphDefinitions.description");
      },
      get ariaLabel() {
        return message("shell.panel.subgraphDefinitions.title");
      },
      placement: "modal",
      allowedPlacements: ["modal"],
      order: 17,
      component: () => <SubgraphDefinitionsDialog app={app} />,
    }),
    registerBuiltinPanel({
      id: "collab",
      get title() {
        return message("shell.panel.workspace.title");
      },
      get description() {
        return message("shell.panel.workspace.description");
      },
      get ariaLabel() {
        return message("shell.panel.workspace.title");
      },
      placement: "modal",
      allowedPlacements: ["modal"],
      order: 20,
      component: (surface) => (
        <CollabPanel app={app} requestClose={() => surface.requestClose()} />
      ),
    }),
  ];
  onCleanup(() => {
    for (const un of unregisterPanels) un();
  });
  const templatesAvailable = createMemo(() => {
    backendsTick();
    return backends().some((backend) => backend.templatesEnabled.get());
  });
  const openTemplates = (
    backend: Backend | undefined = app.libraryBackend(),
  ): void => {
    if (backend?.templatesEnabled.get())
      app.pages.open("templates", backend.id);
  };
  onCleanup(
    app.frontendDoors.command("workflow.new", {
      get label() {
        return message("templatesEntry.blank");
      },
      run: async () => {
        await app.createWorkflow();
      },
    }),
  );
  onCleanup(
    app.keybindings.register({ command: "workflow.new", combo: "Alt+N" }),
  );
  const documentKeys = (command: string): readonly string[] | undefined => {
    settingsTick();
    const combo = app.keybindings.combo(command);
    return combo === undefined ? undefined : shortcutKeys(combo);
  };
  onCleanup(
    app.pages.register({
      id: "templates",
      get title() {
        return message("templatesPage.title");
      },
      icon: LayoutTemplate,
      enabled: () => {
        backendsTick();
        const page = shellTabs().find(
          (tab) => isPageTab(tab) && tab.pageId === "templates",
        );
        return page && isPageTab(page)
          ? backends().some(
              (backend) =>
                backend.id === page.parameters &&
                backend.templatesEnabled.get(),
            )
          : templatesAvailable();
      },
      component: (context) => {
        const backend = app.backends
          .get()
          .find((candidate) => candidate.id === context.tab.parameters);
        if (backend?.protocol !== "dinkster") return undefined;
        return (
          <TemplatesPage
            app={app}
            backend={backend}
            onOpen={(entry) => {
              const ref = entry.ref as TemplateCollectionRef;
              return ref.kind === "remote"
                ? app.openRemoteTemplate(
                    ref.template,
                    entry.title,
                    backend.id,
                    context.tab,
                  )
                : app.openTemplate(
                    ref.pack,
                    ref.id,
                    entry.title,
                    backend.id,
                    context.tab,
                  );
            }}
            onBlank={async () => {
              const workflow = await app.createWorkflow();
              app.setTabTarget(workflow.id, backend.id);
              context.replaceWithWorkflow(workflow);
            }}
            onOpenStorage={() => openStorage(backend)}
          />
        );
      },
    }),
  );
  createEffect(() => {
    if (!templatesAvailable()) {
      return;
    }
    const unregisterSetting = app.settings.register({
      id: "templates.registryUrl",
      get name() {
        return t("settings.templates.registryUrl.name");
      },
      get description() {
        return t("settings.templates.registryUrl.description");
      },
      category: "templates",
      type: "string",
      defaultValue: "",
    });
    const unregisterCommand = app.frontendDoors.command(
      "workflow.openTemplateGallery",
      {
        get label() {
          return message("templatesEntry.fromTemplate");
        },
        run: () => openTemplates(),
        enabled: () => app.libraryBackend()?.templatesEnabled.get() === true,
      },
    );
    const unregisterKeybinding = app.keybindings.register({
      command: "workflow.openTemplateGallery",
      combo: "Alt+T",
    });
    onCleanup(() => {
      unregisterKeybinding();
      unregisterCommand();
      unregisterSetting();
    });
  });
  // The center region resolves every editor through EditorRegistry rather
  // than shell JSX branches.
  const GraphEditor = (editorProps: { readonly host?: EditorHostContext }) => {
    const setupOwner = {};
    const tabs = useSignal(app.tabs);
    const globalActiveTabId = useSignal(app.activeTabId);
    const [documentRevision, setDocumentRevision] = createSolidSignal(0);
    const activeTabId = () => editorProps.host?.tabId() ?? globalActiveTabId();
    const activeEditorTab = () =>
      tabs().find((tab) => tab.id === activeTabId());
    const [sessionFailed, setSessionFailed] = createSolidSignal(false);
    const [recovering, setRecovering] = createSolidSignal(false);
    createEffect(() => {
      const store = activeEditorTab()?.store;
      if (store === undefined || !("status" in store)) {
        setSessionFailed(false);
        return;
      }
      const status = (store as SharedDocumentSession).status;
      const update = () =>
        setSessionFailed(status.get() === "error" || status.get() === "closed");
      update();
      onCleanup(status.subscribe(update));
    });
    const recover = async (): Promise<void> => {
      const tab = activeEditorTab();
      if (!tab || recovering()) return;
      setRecovering(true);
      try {
        const recovered = await app.recoverWorkflow(tab.id);
        if (recovered && managedContext().kind === "workflow")
          redockCurrentWindow();
      } finally {
        setRecovering(false);
      }
    };
    createEffect(() => {
      const tab = activeEditorTab();
      if (tab === undefined) return;
      setDocumentRevision((value) => value + 1);
      const unsubscribe = tab.store.document.subscribe(() =>
        setDocumentRevision((value) => value + 1),
      );
      onCleanup(unsubscribe);
    });
    const empty = (): boolean => {
      documentRevision();
      const tab = activeEditorTab();
      if (tab === undefined) return false;
      const root = tab.store.doc.graphs[tab.store.doc.root];
      return root !== undefined && Object.keys(root.nodes).length === 0;
    };
    // Keep raw kinds and stored values off the first frame, without remounting
    // an established canvas when its engine later reconnects.
    const nodeTablesReady = createMemo((ready: boolean) => {
      backendsTick();
      const tab = activeEditorTab();
      return (
        ready ||
        !props.awaitNodeTables ||
        (tab !== undefined &&
          (app.registryForTab(tab) ?? app.keptRegistryForTab(tab)) !==
            undefined)
      );
    }, false);
    const templatesEnabled = (): boolean => {
      backendsTick();
      const tab = activeEditorTab();
      return tab !== undefined && app.backendForTab(tab).templatesEnabled.get();
    };
    return (
      <div class="graph-editor-with-gallery">
        <div class="graph-editor-canvas">
          <Show when={empty() || nodeTablesReady()}>
            <CanvasHost
              app={app}
              tooltips={tooltips}
              occurrencePlanner={coreOccurrencePlanner}
              {...(sessionFailed()
                ? {
                    stoppedSession: {
                      pending: recovering(),
                      onCopy: () => void recover(),
                    },
                  }
                : {})}
              {...(editorProps.host !== undefined
                ? { host: editorProps.host }
                : {})}
            />
          </Show>
        </div>
        <Show when={empty() && !catalogSetupRequested()}>
          <EditorFirstRunSetup
            backendUrl={activeBackend().baseUrl}
            onStatusChange={(status) => {
              setSetupEditors((current) => {
                const next = new Map(current);
                if (status)
                  next.set(setupOwner, {
                    backend: activeBackend().baseUrl,
                    status,
                  });
                else next.delete(setupOwner);
                return next;
              });
            }}
          />
        </Show>
        <Show
          when={
            templatesEnabled() &&
            !isReadOnlyTab(activeEditorTab()) &&
            !sessionFailed() &&
            empty()
          }
        >
          <ProductCanvasHint
            testId="template-empty-canvas"
            hint={message("templatesEntry.addNode")}
            or={message("templatesEntry.or")}
            action={{
              icon: LayoutTemplate,
              label: message("templateGallery.open"),
              onClick: () =>
                openTemplates(app.backendForTab(activeEditorTab()!)),
            }}
          />
        </Show>
      </div>
    );
  };
  const unregisterEditors = app.frontendDoors.editor(GRAPH_EDITOR_KIND, {
    roles: builtinEditorRoles(GRAPH_EDITOR_KIND),
    get title() {
      return message("shell.editor.graph");
    },
    component: (host) => (
      <GraphEditor {...(host !== undefined ? { host } : {})} />
    ),
  });
  onCleanup(unregisterEditors);
  createEffect(() => {
    if (!appViewEnabled()) return;
    onCleanup(
      app.frontendDoors.editor(APP_EDITOR_KIND, {
        roles: builtinEditorRoles(APP_EDITOR_KIND),
        get title() {
          return message("shell.editor.appView");
        },
        component: (host) => (
          <AppView app={app} {...(host !== undefined ? { host } : {})} />
        ),
      }),
    );
    for (const { id, ...binding } of builtinEditorBindings.filter(
      (binding) => binding.editor === APP_EDITOR_KIND,
    )) {
      onCleanup(app.frontendDoors.editorBinding(id, binding));
    }
  });
  const unregisterGlslEditor = app.frontendDoors.editor(GLSL_EDITOR_KIND, {
    roles: builtinEditorRoles(GLSL_EDITOR_KIND),
    get title() {
      return message("shell.editor.glsl");
    },
    component: (host) => (
      <GlslEditor app={app} {...(host !== undefined ? { host } : {})} />
    ),
  });
  onCleanup(unregisterGlslEditor);
  const unregisterEditorBindings = builtinEditorBindings
    .filter((binding) => binding.editor !== APP_EDITOR_KIND)
    .map(({ id, ...binding }) => app.frontendDoors.editorBinding(id, binding));
  onCleanup(() =>
    unregisterEditorBindings.reverse().forEach((unregister) => unregister()),
  );
  /**
   * Registry-bound command shortcuts (undo, queue, view toggles, ...)
   * dispatch here at the SHELL level, not inside any editor: they must keep
   * working whichever editor kind owns the center region (the graph canvas
   * is unmounted while e.g. the app view renders). Canvas-only keys
   * (copy/paste, lens, camera bookmarks) stay in CanvasHost behind the SAME
   * shortcutSuppressed guard; the defaultPrevented check keeps a key an
   * editor consumed from double-firing as a command.
   */
  const onCommandKeyDown = (e: KeyboardEvent): void => {
    if (props.projectOpening) return;
    dispatchAppCommandKey(
      app,
      e,
      shellTabs().some((tab) => tab.id === activeTabId()),
    );
  };
  window.addEventListener("keydown", onCommandKeyDown);
  onCleanup(() => window.removeEventListener("keydown", onCommandKeyDown));
  const unregisterSearch = registerCoreSearchProviders(app);
  const unbindSearchCatalog = bindSearchCatalog(app);
  onCleanup(unbindSearchCatalog);
  onCleanup(() => unregisterSearch.forEach((dispose) => dispose()));
  const editorsTick = useSignal(app.editors.changed);
  // Keyboard traversal between editor groups, in the tree's reading order.
  const focusEditorGroupByOffset = (offset: 1 | -1): void => {
    const layout = displayLayout();
    const groups = layoutGroups(layout.root);
    if (groups.length < 2) return;
    const index = groups.findIndex(
      (group) => group.id === layout.focusedGroupId,
    );
    const next = groups[(index + offset + groups.length) % groups.length]!;
    updateSplitLayout((current) => focusGroup(current, next.id));
    queueMicrotask(() =>
      document.getElementById(splitPanelDomId(next.id))?.focus(),
    );
  };
  const unregisterGroupFocus = [
    app.frontendDoors.command("view.focusNextEditorGroup", {
      get label() {
        return message("command.view.focusNextEditorGroup");
      },
      run: () => focusEditorGroupByOffset(1),
    }),
    app.frontendDoors.command("view.focusPreviousEditorGroup", {
      get label() {
        return message("command.view.focusPreviousEditorGroup");
      },
      run: () => focusEditorGroupByOffset(-1),
    }),
    app.keybindings.register({
      command: "view.focusNextEditorGroup",
      combo: "F6",
    }),
    app.keybindings.register({
      command: "view.focusPreviousEditorGroup",
      combo: "Shift+F6",
    }),
  ];
  onCleanup(() => unregisterGroupFocus.forEach((dispose) => dispose()));
  const panelsTick = useSignal(app.panels.changed);
  /**
   * Return a floating/windowed panel home through the move boundary, so
   * registry placement and dock-zone membership always change together. The
   * direct placement write remains only as the fallback for panels with no
   * zone home (modal/floating defaults) that the boundary refuses.
   */
  const returnPanel = (id: string, fallback: PanelPlacement): void => {
    if (returnPanelToZone(app.panels, app.dock, id)) return;
    app.panels.setPlacement(id, fallback);
  };
  let previousPanelWindows = new Map<string, DesktopPanelPlacement>();
  createEffect(() => {
    panelsTick();
    const next = new Map(
      managedLayout().windows.flatMap((entry) =>
        entry.kind === "panel"
          ? [[entry.panelId, entry.returnPlacement] as const]
          : [],
      ),
    );
    const previous = previousPanelWindows;
    previousPanelWindows = next;
    for (const [id, placement] of previous) {
      if (!next.has(id)) returnPanel(id, placement);
    }
    for (const id of next.keys())
      movePanel(app.panels, app.dock, id, { kind: "window" });
  });
  const panelIsDetached = (id: string): boolean => detachedPanelIds().has(id);
  // DockLayout membership is the durable zone authority. PanelRegistry's
  // live placement only suppresses floating or windowed members.
  const requestedZoneOpen = (zone: DockZoneId): boolean => {
    dockLayoutState();
    panelsTick();
    return app.dock.effective().zones[zone].open;
  };
  const zoneOpen = (zone: DockZoneId): boolean =>
    requestedZoneOpen(zone) &&
    (zone === "bottom" || sidePanelSizes()[zone] > 0);
  const zoneView = (zone: DockZoneId) => {
    dockLayoutState();
    panelsTick();
    return zoneTabsView(app.panels, app.dock, zone, panelIsDetached);
  };
  const zoneSections = (zone: DockZoneId) => {
    dockLayoutState();
    panelsTick();
    return zoneSectionsView(app.panels, app.dock, zone, panelIsDetached);
  };
  const zoneSplit = (zone: DockZoneId): number => {
    dockLayoutState();
    return app.dock.effective().zones[zone].split;
  };
  /** Whether `id` is the active tab of ANY of the zone's visible sections. */
  const zoneHasActive = (zone: DockZoneId, id: string): boolean =>
    zoneSections(zone).some((section) => section.activeId === id);
  const railOpen = () => zoneOpen("right");
  const leftView = () => zoneView("left");
  const bottomView = () => zoneView("bottom");
  const railView = () => zoneView("right");
  const leftPanels = () => leftView().panels;
  const leftActiveId = () => leftView().activeId;
  const bottomZonePanels = () => bottomView().panels;
  const bottomActiveId = () => bottomView().activeId;
  const dockPanels = leftPanels;
  const railPanels = () => railView().panels;
  // Aggregate rail-panel indicators onto the region toggle, so attention
  // stays discoverable while the rail is collapsed or the panel's tab is
  // clipped into the overflow menu.
  const railIndicator = (): PanelIndicator | undefined =>
    aggregatePanelIndicators(railPanels().map((panel) => panel.indicator?.()));
  const railAttention = (): ProductAttention | undefined => {
    const indicator = railIndicator();
    return (
      indicator && {
        count: indicator.count,
        tone: indicator.severity === "error" ? "problem" : indicator.severity,
        label: indicator.label,
      }
    );
  };
  const railActiveId = () => railView().activeId;
  const leftOpen = () => zoneOpen("left") && leftPanels().length > 0;
  const bottomOpen = () => zoneOpen("bottom") && bottomZonePanels().length > 0;
  let bodyElement!: HTMLDivElement;
  const [sideSpace, setSideSpace] = createSolidSignal<{
    single: number;
    both: number;
  }>();
  const [mobileSideWidth, setMobileSideWidth] = createSolidSignal<number>();
  const [bottomSpace, setBottomSpace] = createSolidSignal(
    REGION_SIZE_BOUNDS.bottom.fallback,
  );
  const [preferredSide, setPreferredSide] = createSolidSignal<"left" | "right">(
    "right",
  );
  const sideRequests = createMemo(() => {
    const left = requestedZoneOpen("left") && leftPanels().length > 0;
    const right = requestedZoneOpen("right");
    return { left, right };
  });
  createEffect((previous: { left: boolean; right: boolean } | undefined) => {
    const requested = sideRequests();
    if (requested.left && !previous?.left) setPreferredSide("left");
    else if (requested.right && !previous?.right) setPreferredSide("right");
    return requested;
  });
  const initialSideSizes = {
    left: 0,
    right: 0,
    requestedLeft: false,
    requestedRight: false,
    dock: 0,
    rail: 0,
    space: sideSpace(),
    preferred: preferredSide(),
  };
  const sidePanelSizes = createMemo((previous: typeof initialSideSizes) => {
    const requested = sideRequests();
    const space = sideSpace();
    const first = preferredSide();
    const input = {
      requestedLeft: requested.left,
      requestedRight: requested.right,
      dock: dockWidth(),
      rail: railWidth(),
      space,
      preferred: first,
    };
    const sizes = {
      left: requested.left ? input.dock : 0,
      right: requested.right ? input.rail : 0,
    };
    // Mobile sheets fill the overlay; content and motion use that width without changing preferences.
    if (space === undefined)
      return {
        ...input,
        left: requested.left ? (mobileSideWidth() ?? input.dock) : 0,
        right: requested.right ? (mobileSideWidth() ?? input.rail) : 0,
      };
    if (requested.left && requested.right) {
      const other = first === "left" ? "right" : "left";
      if (
        space.both <
        REGION_SIZE_BOUNDS.left.min + REGION_SIZE_BOUNDS.right.min
      ) {
        sizes[other] = 0;
        sizes[first] = Math.min(
          sizes[first],
          Math.max(REGION_SIZE_BOUNDS[first].min, space.single),
        );
      } else {
        // Opening preserves the new panel first; rendered constraints never overwrite preferences.
        sizes[first] = Math.min(
          sizes[first],
          space.both - REGION_SIZE_BOUNDS[other].min,
        );
        sizes[other] = Math.min(sizes[other], space.both - sizes[first]);
        if (
          previous.requestedLeft &&
          previous.requestedRight &&
          previous.preferred === first &&
          previous.space?.both === space.both &&
          previous.space.single === space.single
        ) {
          // A size edit moves only its own edge, even when its neighbour was narrowed on opening.
          if (input.dock !== previous.dock && input.rail === previous.rail) {
            sizes.right = previous.right;
            sizes.left = Math.min(input.dock, space.both - sizes.right);
          } else if (
            input.rail !== previous.rail &&
            input.dock === previous.dock
          ) {
            sizes.left = previous.left;
            sizes.right = Math.min(input.rail, space.both - sizes.left);
          } else if (
            input.dock === previous.dock &&
            input.rail === previous.rail
          ) {
            sizes.left = previous.left;
            sizes.right = previous.right;
          }
        }
      }
    } else {
      if (requested.left)
        sizes.left = Math.min(
          sizes.left,
          Math.max(REGION_SIZE_BOUNDS.left.min, space.single),
        );
      if (requested.right)
        sizes.right = Math.min(
          sizes.right,
          Math.max(REGION_SIZE_BOUNDS.right.min, space.single),
        );
    }
    return { ...input, ...sizes };
  }, initialSideSizes);
  const setRegionOpen = (zone: DockZoneId, open: boolean): void => {
    if (open && zone !== "bottom") setPreferredSide(zone);
    app.dock.setOpen(zone, open);
  };
  onMount(() => {
    if (managedContext().kind === "panel") return;
    const sidebar = bodyElement.querySelector<HTMLElement>(
      ":scope > .left-sidebar",
    )!;
    const measure = (): void => {
      const style = getComputedStyle(bodyElement);
      const gap = Number.parseFloat(style.columnGap) || 0;
      const sidebarWidth = sidebar.getBoundingClientRect().width;
      const sidebarShare =
        sidebarWidth > 0
          ? sidebarWidth +
            gap +
            Number.parseFloat(getComputedStyle(sidebar).marginRight)
          : 0;
      const available =
        bodyElement.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight) -
        sidebarShare -
        200;
      setMobileSideWidth(
        bodyElement.clientWidth > 0 && bodyElement.clientWidth <= 520
          ? Math.max(0, bodyElement.clientWidth - 54)
          : undefined,
      );
      setSideSpace(
        bodyElement.clientWidth <= 520
          ? undefined
          : {
              single: Math.max(0, Math.floor(available - gap)),
              both: Math.max(0, Math.floor(available - 2 * gap)),
            },
      );
      const tabHeight = Math.max(
        0,
        ...Array.from(
          bodyElement.querySelectorAll<HTMLElement>(
            ".editor-group > .tab-strip",
          ),
          (strip) => strip.getBoundingClientRect().height,
        ),
      );
      setBottomSpace(
        Math.max(
          REGION_SIZE_BOUNDS.bottom.min,
          Math.floor(bodyElement.clientHeight - tabHeight - 160 - gap),
        ),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bodyElement);
    observer.observe(sidebar);
    if (regionElement) observer.observe(regionElement);
    measure();
    onCleanup(() => observer.disconnect());
  });
  const maximumRegionSize = (region: ShellRegion): number => {
    if (region === "bottom") return bottomSpace();
    const space = sideSpace();
    const opposite =
      region === "left" ? renderedRailWidth() : renderedDockWidth();
    const oppositeOpen = region === "left" ? railOpen() : leftOpen();
    return Math.max(
      REGION_SIZE_BOUNDS[region].min,
      space === undefined
        ? (bodyElement?.clientWidth ?? REGION_SIZE_BOUNDS[region].fallback)
        : oppositeOpen
          ? space.both - opposite
          : space.single,
    );
  };
  const renderedDockWidth = () => sidePanelSizes().left;
  const renderedRailWidth = () => sidePanelSizes().right;
  const renderedBottomHeight = () =>
    Math.min(bottomHeight(), maximumRegionSize("bottom"));
  const [paintedDockWidth, setPaintedDockWidth] = createSolidSignal(0);
  const [paintedRailWidth, setPaintedRailWidth] = createSolidSignal(0);
  const [dockContentProgress, setDockContentProgress] = createSolidSignal(0);
  const [railContentProgress, setRailContentProgress] = createSolidSignal(0);
  for (const side of ["left", "right"] as const) {
    const target = createMemo(() =>
      side === "left" ? renderedDockWidth() : renderedRailWidth(),
    );
    const painted = side === "left" ? paintedDockWidth : paintedRailWidth;
    const publish = side === "left" ? setPaintedDockWidth : setPaintedRailWidth;
    const content = side === "left" ? dockContentProgress : railContentProgress;
    const publishContent =
      side === "left" ? setDockContentProgress : setRailContentProgress;
    let previous: number | undefined;
    createEffect(() => {
      const width = target();
      // Include the shell gap in the animation so removing the host cannot jump the edge.
      const end = width > 0 ? width + 6 : 0;
      const toggled =
        previous !== undefined && (previous === 0) !== (width === 0);
      previous = width;
      const duration = toggled
        ? width > 0
          ? productMotion.panelOpen
          : productMotion.panelClose
        : 0;
      const cancelWidth = animateProductNumber(
        untrack(painted),
        end,
        duration,
        publish,
      );
      const cancelContent = animateProductNumber(
        untrack(content),
        width > 0 ? 1 : 0,
        duration,
        publishContent,
      );
      onCleanup(() => {
        cancelWidth();
        cancelContent();
      });
    });
  }
  const [panelDrag, setPanelDrag] = createSolidSignal<PanelDragModel>();
  let panelDragWidth = 0;
  let panelDragPointerId: number | undefined;
  let disposePanelDrag: (() => void) | undefined;
  let updatePanelDragTabFit:
    | ((fit: PanelDragTabFit | undefined) => void)
    | undefined;
  const publishPanelDrag = (drag: PanelDragModel | undefined): void => {
    const active = drag?.started === true && !drag.rolledBack;
    if (active) {
      tooltips.hide();
      bodyElement.style.setProperty("--tab-drag-width", `${panelDragWidth}px`);
    } else bodyElement.style.removeProperty("--tab-drag-width");
    setPanelDrag(drag);
    document.body.classList.toggle("panel-drag-active", active);
    document.body.classList.toggle(
      "panel-drag-not-allowed",
      active && drag.preview?.allowed === false,
    );
  };
  const dragRect = (value: DOMRect): PanelDragRect => ({
    left: value.left,
    top: value.top,
    right: value.right,
    bottom: value.bottom,
  });
  const capturePanelDragSnapshot = ():
    | ReturnType<typeof createPanelDragSnapshot>
    | undefined => {
    const center = bodyElement.querySelector<HTMLElement>(
      ":scope > .canvas-pane",
    );
    const canvas = center?.querySelector<HTMLElement>(
      ":scope > .editor-split-region",
    );
    if (!center || !canvas) return undefined;
    const state = app.dock.effective();
    const visibleZones: Partial<
      Record<DockZoneId, PanelDragVisibleZoneGeometry>
    > = {};
    for (const host of bodyElement.querySelectorAll<HTMLElement>(
      ".dock-zone[data-zone]",
    )) {
      const zone = DOCK_ZONE_IDS.find(
        (candidate) => candidate === host.dataset["zone"],
      );
      const hostRect = host.getBoundingClientRect();
      if (zone === undefined || hostRect.width === 0 || hostRect.height === 0)
        continue;
      const sections: PanelDragSectionGeometry[] = [];
      for (const element of host.querySelectorAll<HTMLElement>(
        ".dock-zone-section[data-section]",
      )) {
        const section = Number.parseInt(element.dataset["section"] ?? "", 10);
        const tabStrip = element.querySelector<HTMLElement>(".product-tablist");
        const body = element.querySelector<HTMLElement>(
          ".product-tabpanel:not([hidden])",
        );
        const overflowButton = element.querySelector<HTMLElement>(
          '[data-panel-title], [data-testid="dock-zone-overflow-button"]',
        );
        if (Number.isNaN(section) || tabStrip === null || body === null)
          continue;
        sections.push({
          section,
          bodyRect: dragRect(body.getBoundingClientRect()),
          tabStrip: {
            rect: dragRect(tabStrip.getBoundingClientRect()),
            slots: [
              ...tabStrip.querySelectorAll<HTMLElement>(
                ".product-tab[data-tab-id]",
              ),
            ].map((slot) => ({
              id: slot.dataset["tabId"]!,
              rect: dragRect(slot.getBoundingClientRect()),
            })),
          },
          appendRects:
            overflowButton === null
              ? []
              : [dragRect(overflowButton.getBoundingClientRect())],
        });
      }
      if (sections.length === 0) continue;
      visibleZones[zone] = { rect: dragRect(hostRect), sections };
    }
    return createPanelDragSnapshot({
      viewportRect: {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      },
      centerRect: dragRect(center.getBoundingClientRect()),
      canvasRect: dragRect(canvas.getBoundingClientRect()),
      zoneSizes: {
        left: dockWidth(),
        right: railWidth(),
        bottom: bottomHeight(),
      },
      zoneOrders: {
        left: state.zones.left.sections.map((section) => section.tabs),
        right: state.zones.right.sections.map((section) => section.tabs),
        bottom: state.zones.bottom.sections.map((section) => section.tabs),
      },
      visibleZones,
    });
  };
  const beginPanelDrag = (down: PointerEvent): void => {
    const target =
      down.target instanceof Element
        ? down.target.closest<HTMLElement>(
            ".dock-zone .product-tab[data-tab-id], .dock-zone [data-panel-title][data-tab-id]",
          )
        : null;
    if (target === null || down.button !== 0) return;
    const pointerId = down.pointerId;
    if (
      panelDragPointerDisposition(panelDragPointerId, pointerId) !== "start"
    ) {
      down.preventDefault();
      down.stopImmediatePropagation();
      return;
    }
    const panelId = target.dataset["tabId"];
    const zoneElement = target.closest<HTMLElement>(".dock-zone[data-zone]");
    const originZone = DOCK_ZONE_IDS.find(
      (zone) => zone === zoneElement?.dataset["zone"],
    );
    const descriptor =
      panelId === undefined ? undefined : app.panels.get(panelId);
    const snapshot = capturePanelDragSnapshot();
    if (
      panelId === undefined ||
      originZone === undefined ||
      descriptor === undefined ||
      snapshot === undefined
    )
      return;

    disposePanelDrag?.();
    const tab = target.matches("[data-panel-title]")
      ? target
          .closest(".dock-zone-section")!
          .querySelector<HTMLElement>(
            `.product-tab[data-tab-id="${CSS.escape(panelId)}"]`,
          )!
      : target;
    const tablist = tab.closest<HTMLElement>(".product-tablist")!;
    const display = tablist.style.display;
    const tabDisplay = tab.style.display;
    // Title-only headers stretch, but their mounted tab has the landing-row size.
    tablist.style.display = "flex";
    tab.style.display = "block";
    panelDragWidth = tab.getBoundingClientRect().width;
    tab.style.display = tabDisplay;
    tablist.style.display = display;
    panelDragPointerId = pointerId;
    let drag = beginPanelDragModel(
      pointerId,
      panelId,
      { x: down.clientX, y: down.clientY },
      snapshot,
      {
        zones: DOCK_ZONE_IDS.filter((zone) =>
          canDockInZone(descriptor.allowedPlacements, zone),
        ),
        floating: descriptor.allowedPlacements.includes("floating"),
      },
    );
    updatePanelDragTabFit = (tabFit) => {
      if (panelDrag() === undefined || drag.rolledBack) return;
      drag = movePanelDragModel({ ...drag, tabFit }, pointerId, drag.point);
      publishPanelDrag(drag);
    };
    let captured = false;
    let disposed = false;
    let clickCleanupTimer: ReturnType<typeof setTimeout> | undefined;
    const suppressNativeClick = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      target.removeEventListener("click", suppressNativeClick, true);
      if (clickCleanupTimer !== undefined) clearTimeout(clickCleanupTimer);
    };
    const releaseClickSuppressionSoon = (): void => {
      clickCleanupTimer = setTimeout(() => {
        target.removeEventListener("click", suppressNativeClick, true);
        clickCleanupTimer = undefined;
      }, 0);
    };
    target.addEventListener("click", suppressNativeClick, true);
    down.preventDefault();

    const cleanup = (): void => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancelPointer);
      window.removeEventListener("keydown", cancelKey, true);
      window.removeEventListener("scroll", invalidateSnapshot, true);
      window.removeEventListener("resize", invalidateSnapshot);
      target.removeEventListener("lostpointercapture", lostCapture);
      if (captured && target.hasPointerCapture(pointerId))
        target.releasePointerCapture(pointerId);
      if (panelDragPointerId === pointerId) panelDragPointerId = undefined;
      updatePanelDragTabFit = undefined;
      if (disposePanelDrag === dispose) disposePanelDrag = undefined;
    };
    const rollback = (): void => {
      if (disposed || drag.rolledBack) return;
      drag = rollbackPanelDragModel(drag, pointerId);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("keydown", cancelKey, true);
      window.removeEventListener("scroll", invalidateSnapshot, true);
      window.removeEventListener("resize", invalidateSnapshot);
      target.removeEventListener("lostpointercapture", lostCapture);
      if (captured && target.hasPointerCapture(pointerId))
        target.releasePointerCapture(pointerId);
      captured = false;
      publishPanelDrag(undefined);
    };
    const dispose = (): void => {
      cleanup();
      publishPanelDrag(undefined);
      target.removeEventListener("click", suppressNativeClick, true);
      if (clickCleanupTimer !== undefined) clearTimeout(clickCleanupTimer);
    };
    const invalidateSnapshot = (event: Event): void => {
      const scroller = event.target;
      if (
        event.type === "scroll" &&
        scroller instanceof Element &&
        bodyElement.contains(scroller)
      ) {
        // A dock tab strip scrolling its own tabs moves no drop box; the strip
        // measures its insertion slots itself and keeps them in step.
        if (scroller.matches(".dock-zone .product-tablist")) return;
        const panelBody = scroller.closest(".dock-zone .product-tabpanel");
        // Scrolling panel content cannot move its enclosing drop box. Anything
        // containing the source or measured geometry still invalidates it.
        if (
          panelBody !== null &&
          scroller !== panelBody &&
          !scroller.contains(target) &&
          ![
            ...bodyElement.querySelectorAll(
              '.canvas-pane, .editor-split-region, .dock-zone, .dock-zone-section, .product-tabpanel, .product-tablist, .product-tab, [data-testid="dock-zone-overflow-button"]',
            ),
          ].some((element) => scroller.contains(element))
        )
          return;
      }
      rollback();
    };
    const cancelKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      rollback();
    };
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      const wasStarted = drag.started;
      drag = movePanelDragModel(drag, pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      if (!drag.started) return;
      if (!wasStarted && !captured) {
        try {
          target.addEventListener("lostpointercapture", lostCapture);
          target.setPointerCapture(pointerId);
          captured = true;
        } catch {
          target.removeEventListener("lostpointercapture", lostCapture);
          event.preventDefault();
          event.stopImmediatePropagation();
          rollback();
          cleanup();
          releaseClickSuppressionSoon();
          return;
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      publishPanelDrag(drag);
    };
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      // Restore the unshifted row before the release-time geometry check.
      publishPanelDrag(undefined);
      const currentSnapshot = drag.started
        ? capturePanelDragSnapshot()
        : undefined;
      const action = panelDragReleaseAction(
        drag,
        currentSnapshot === undefined
          ? undefined
          : {
              snapshot: currentSnapshot,
              point: { x: event.clientX, y: event.clientY },
            },
      );
      const preview = drag.preview;
      cleanup();
      publishPanelDrag(undefined);
      if (action === "click") {
        app.dock.activate(originZone, panelId);
        queueMicrotask(() => target.focus({ preventScroll: true }));
      } else if (action === "commit" && preview !== undefined) {
        const destinationZone =
          preview.target.kind === "floating" ? undefined : preview.target.zone;
        // A split drop opens the zone's next section; an edge drop on a
        // closed zone appends to its first section.
        const moved =
          preview.target.kind === "floating"
            ? movePanel(app.panels, app.dock, panelId, { kind: "floating" })
            : preview.target.kind === "split"
              ? movePanel(app.panels, app.dock, panelId, {
                  kind: "zone",
                  zone: preview.target.zone,
                  section: preview.target.section,
                  index: 0,
                })
              : movePanel(app.panels, app.dock, panelId, {
                  kind: "zone",
                  zone: preview.target.zone,
                  section:
                    preview.target.kind === "edge" ? 0 : preview.target.section,
                  index: preview.target.index,
                });
        if (moved && destinationZone !== undefined) {
          queueMicrotask(() => {
            const handle =
              destinationZone === "left" && activityBarVisible()
                ? "[data-panel-title]"
                : ".product-tab";
            bodyElement
              .querySelector<HTMLElement>(
                `.dock-zone[data-zone="${destinationZone}"] ${handle}[data-tab-id="${CSS.escape(panelId)}"]`,
              )
              ?.focus({ preventScroll: true });
          });
        }
      }
      releaseClickSuppressionSoon();
    };
    const cancelPointer = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      rollback();
      cleanup();
      releaseClickSuppressionSoon();
    };
    const lostCapture = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      captured = false;
      rollback();
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("keydown", cancelKey, true);
    window.addEventListener("scroll", invalidateSnapshot, true);
    window.addEventListener("resize", invalidateSnapshot);
    disposePanelDrag = dispose;
  };
  onCleanup(() => {
    disposePanelDrag?.();
    document.body.classList.remove(
      "panel-drag-active",
      "panel-drag-not-allowed",
    );
  });
  const floatingPanels = () => {
    panelsTick();
    // A `when()`-gated panel renders nothing while its gate answers false
    // (same rule as zone tabs); the floating override survives, so the
    // overlay returns when the gate flips back.
    return app.panels
      .inPlacement("floating")
      .filter((panel) => panel.when?.() ?? true);
  };
  const floatPanel = (panelId: string): void => {
    movePanel(app.panels, app.dock, panelId, { kind: "floating" });
  };
  const regionOf = (
    id: string,
  ): Extract<DockZoneId, "left" | "bottom"> | undefined => {
    // These callers route only activity-bar regions; right-zone panels have
    // no per-panel activity-bar toggle.
    panelsTick();
    dockLayoutState();
    const zone = panelDockZone(app.panels, app.dock, id);
    return zone === "left" || zone === "bottom" ? zone : undefined;
  };
  const toggleSidebarPanel = (id: string): void => {
    const zone = regionOf(id);
    if (zone === undefined) return;
    const open = !(zoneOpen(zone) && zoneHasActive(zone, id));
    if (open && zone !== "bottom") setPreferredSide(zone);
    setPanelOpen(app.panels, app.dock, id, zone, open);
  };
  const sidebarPressed = (id: string): boolean => {
    const zone = regionOf(id);
    return zone !== undefined && zoneOpen(zone) && zoneHasActive(zone, id);
  };
  const toggleLeftRegion = (): void => {
    if (leftPanels().length > 0) setRegionOpen("left", !leftOpen());
  };
  const toggleBottomRegion = (): void => {
    if (bottomZonePanels().length > 0)
      app.dock.setOpen("bottom", !bottomOpen());
  };
  /** The layout menu holds the region switches the bar is not showing, then Reset layout. */
  const layoutMenuItems = (narrow: boolean): readonly ProductMenuItem[] => [
    ...(narrow
      ? [
          {
            label: message("shell.layout.leftPanel"),
            checked: leftOpen(),
            disabled: leftPanels().length === 0,
            onSelect: toggleLeftRegion,
          },
          {
            label: message("shell.layout.bottomPanel"),
            checked: bottomOpen(),
            disabled: bottomZonePanels().length === 0,
            onSelect: toggleBottomRegion,
          },
          {
            label: message("shell.layout.rightPanel"),
            checked: railOpen(),
            attention: railAttention(),
            onSelect: () => setRegionOpen("right", !railOpen()),
          },
        ]
      : []),
    {
      label: message("shell.layout.leftBar"),
      checked: activityBarVisible(),
      onSelect: () =>
        app.shell.activityBarVisible.update((visible) => !visible),
    },
    {
      label: message("shell.layout.statusBar"),
      checked: statusBarVisible(),
      onSelect: () => app.shell.statusBarVisible.update((visible) => !visible),
    },
    {
      label: message("shell.layout.reset"),
      onSelect: () => {
        app.shell.resetVisibility();
        app.dock.resetOpen();
      },
    },
  ];
  let layoutMenu!: HTMLSpanElement;
  const layoutMenuRequests = useSignal(app.layoutMenuRequests);
  // The command opens the layout menu like a click, or focuses its first item when it is open,
  // and focus goes back to where it was when the menu closes. A menu item that runs the
  // command restores focus to its own trigger first, so this waits for that.
  createEffect(
    on(
      layoutMenuRequests,
      () =>
        queueMicrotask(() => {
          const trigger = layoutMenu.querySelector<HTMLButtonElement>(
            'button[aria-haspopup="menu"]',
          );
          if (trigger === null) return;
          if (trigger.getAttribute("aria-expanded") === "true") {
            document
              .getElementById(trigger.getAttribute("aria-controls") ?? "")
              ?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')
              ?.focus();
            return;
          }
          const previous =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : undefined;
          trigger.click();
          const observer = new MutationObserver(() => {
            if (trigger.getAttribute("aria-expanded") === "true") return;
            observer.disconnect();
            if (
              previous?.isConnected &&
              (document.activeElement === trigger ||
                document.activeElement === document.body)
            )
              previous.focus();
          });
          observer.observe(trigger, {
            attributes: true,
            attributeFilter: ["aria-expanded"],
          });
        }),
      { defer: true },
    ),
  );
  const [projectName, setProjectName] = createSolidSignal(
    props.initialProjectName,
  );
  createEffect(() => props.shell?.setEditorProjectName(projectName()));
  const activeProjectPage = createPageLoad<LibraryProject>();
  let projectDeletedHandled = false;
  createEffect(() => {
    const backend = backends()[0];
    if (backend?.protocol !== "dinkster") return;
    const projectId = activeProjectId();
    const baseRead = engineProjectRead(backend.connection, projectId);
    const wrapped = Object.assign(
      () => homeRecovery?.read(baseRead) ?? baseRead(),
      { retained: baseRead.retained, versioned: true as const },
    );
    void activeProjectPage.load(wrapped, { loading: false });
  });
  createEffect(() => {
    const current = activeProjectPage.value();
    if (current !== undefined) setProjectName(current.name);
  });
  createEffect(() => {
    const failure = activeProjectPage.error();
    const project = activeProjectId();
    if (
      project === DEFAULT_PROJECT_ID ||
      projectDeletedHandled ||
      !(failure instanceof RequestFailure) ||
      failure.status !== 404
    )
      return;
    if (
      app.connection.status.get() !== "connected" ||
      (homeRecovery !== undefined && homeRecovery.state() !== "ready")
    )
      return;
    projectDeletedHandled = true;
    if (props.shell?.projectDeleted)
      void props.shell.projectDeleted(project, true);
    else {
      app.dispose();
      void clearProjectBrowserState(project).then(() => location.assign("/"));
    }
  });
  const account = createAccountSession(() => app.connection, "");
  const projectPrincipal = createMemo(() => {
    const connection = backends()[0]?.connection;
    return connection ? useSignal(connection.principalGeneration) : () => 0;
  });
  const projectList = createMemo(() => {
    const connection = backends()[0]?.connection;
    projectPrincipal()();
    const page = createPageLoad<readonly LibraryProject[]>();
    const read = connection
      ? engineProjectsRead(connection)
      : async (): Promise<readonly LibraryProject[]> => {
          throw new Error(message("request.projectsLoadFailed"));
        };
    const items = createMemo((): readonly ProductProject[] | undefined =>
      page
        .value()
        ?.filter((project) => !project.deleted)
        .map(({ id, name }) => ({ id, name })),
    );
    return {
      page: { value: items, error: page.error },
      load: () => page.load(read),
    };
  });
  const readProjectList = (): void => {
    void projectList().load();
  };
  const openProjects = (focusNewProject: boolean): void => {
    if (!props.projectOpening) app.flushPersistTabs(true);
    if (props.shell) props.shell.showProjects({ newProject: focusNewProject });
    else
      window.location.assign(
        urlForView(new URL(window.location.href), {
          kind: "projects",
          newProject: focusNewProject,
        }).toString(),
      );
  };
  // The account lives in the left bar. While that bar is hidden the Dinkster menu
  // carries it as one row that opens the left bar button's menu, so Settings stays in view.
  const accountMenuActions = (): readonly AppMenuAction[] => {
    const status = account.status();
    if (activityBarVisible() || status?.available !== true) return [];
    if (account.pending()) {
      return [
        {
          id: "account",
          label: message("shell.account.signingIn"),
          children: [
            ...(account.authorizationUrl() === undefined
              ? []
              : [
                  {
                    id: "account.openSignInPage",
                    label: message("shell.account.openSignInPage"),
                    run: () => account.openSignInPage(),
                  },
                ]),
            {
              id: "account.cancelSignIn",
              label: message("shell.account.cancelSignIn"),
              run: () => account.cancelSignIn(),
            },
          ],
        },
      ];
    }
    if (status.signedIn) {
      const name = status.profile?.displayName?.trim() || "";
      const email = status.profile?.email?.trim() || "";
      const identity = name || email || message("shell.account.signedIn");
      return [
        {
          id: "account",
          label: identity,
          children: [
            {
              id: "account.identity",
              label: identity,
              ...(name && email && email !== name ? { hint: email } : {}),
            },
            {
              id: "account.signOut",
              label: message("shell.account.signOut"),
              run: () => account.signOut(),
            },
          ],
        },
      ];
    }
    return status.signInUnavailableReason ===
      "account-sign-in-requires-engine-machine"
      ? [
          {
            id: "account.signIn",
            label: message("shell.account.signInRequiresEngineMachine"),
          },
        ]
      : [
          {
            id: "account.signIn",
            label: message("shell.account.signIn"),
            run: () => account.signIn(),
          },
        ];
  };
  const modalDescriptor = () => {
    panelsTick();
    const id = modalPanel();
    return id !== "" && app.panels.placementOf(id) === "modal"
      ? app.panels.get(id)
      : undefined;
  };
  const closeModal = () => app.modalPanel.set("");
  const focusPanelToggle = (panelId: string): void => {
    queueMicrotask(() => {
      const buttons = shellEl.querySelectorAll<HTMLButtonElement>(
        "[data-panel-toggle]",
      );
      Array.from(buttons)
        .find((button) => button.dataset.panelToggle === panelId)
        ?.focus();
    });
  };
  const closeZone = (zone: Extract<DockZoneId, "left" | "bottom">): void => {
    const activeId = zoneView(zone).activeId;
    app.dock.setOpen(zone, false);
    if (zone === "left" && activityBarVisible() && activeId !== undefined)
      focusPanelToggle(activeId);
    else
      queueMicrotask(() =>
        shellEl
          .querySelector<HTMLButtonElement>(
            `[data-testid="${zone === "bottom" ? "bottom" : "left"}-panel-toggle"]`,
          )
          ?.focus(),
      );
  };
  const closeRail = (): void => {
    app.dock.setOpen("right", false);
    queueMicrotask(() =>
      shellEl
        .querySelector<HTMLButtonElement>('[data-testid="rail-toggle"]')
        ?.focus(),
    );
  };
  const popOutPanel = (
    panelId: string,
    returnPlacement: DesktopPanelPlacement,
  ): void => {
    const desktop = desktopBridge();
    if (desktop) {
      void desktop.openPanelWindow(panelId, returnPlacement);
      return;
    }
    openBrowserPopout({
      dinksterWindow: `browser-panel-${panelId}`,
      dinksterWindowKind: "panel",
      dinksterPanel: panelId,
      dinksterPanelReturn: returnPlacement,
    });
  };
  const redockCurrentWindow = (): void => {
    const desktop = desktopBridge();
    if (desktop) void desktop.redockWindow();
    else window.close();
  };
  const projectUrl = (projectId: string): URL => {
    const url = new URL(window.location.href);
    url.search =
      projectId === DEFAULT_PROJECT_ID
        ? ""
        : new URLSearchParams({ [PROJECT_URL_PARAM]: projectId }).toString();
    return url;
  };
  const switchProject = (projectId: string): void => {
    if (projectId === activeProjectId()) return;
    app.flushPersistTabs();
    if (props.shell) return props.shell.openProject(projectId);
    const desktop = desktopBridge();
    if (desktop) {
      // The shell rolls the binding back on failure; the window stays on the
      // current project, so failure only needs to be visible, not handled.
      desktop
        .switchProject(projectId)
        .catch((error: unknown) =>
          console.error("project switch failed", error),
        );
      return;
    }
    window.location.assign(projectUrl(projectId).toString());
  };
  const openProjectWindow = (projectId: string): void => {
    app.flushPersistTabs();
    const desktop = desktopBridge();
    if (desktop) {
      desktop
        .openProjectWindow(projectId)
        .catch((error: unknown) =>
          console.error("project window failed", error),
        );
      return;
    }
    window.open(projectUrl(projectId).toString(), "_blank");
  };
  const nativePanelDescriptor = () => {
    panelsTick();
    const context = managedContext();
    const panel =
      context.kind === "panel" ? app.panels.get(context.panelId) : undefined;
    // A `when()`-gated panel is unavailable while its gate answers false
    // (same rule as zone tabs and the floating overlay).
    return panel !== undefined && (panel.when?.() ?? true) ? panel : undefined;
  };

  /**
   * One editor group: its own tab strip and editor stage, absolutely
   * positioned inside the split region. Every pane is real laid-out DOM at
   * its true size, so container-width driven editors (App View) choose
   * their presentation per pane.
   */
  const EditorGroupPane = (p: { readonly groupId: string }) => {
    let sectionElement!: HTMLElement;
    const recentDocuments = useSignal(app.recentDocuments.entries);
    const now = useNow();
    const group = (): EditorGroup =>
      findGroup(displayLayout(), p.groupId) ?? {
        kind: "group",
        id: p.groupId,
        tabIds: [],
        activeTabId: "",
      };
    const paneFocused = (): boolean =>
      displayLayout().focusedGroupId === p.groupId;
    const soleGroup = (): boolean =>
      layoutGroups(displayLayout().root).length === 1;
    const paneRect = (): SplitRect | undefined =>
      regionRects().groups.find((entry) => entry.id === p.groupId)?.rect;
    const groupTabs = (): readonly AppTab[] => {
      const byId = new Map(windowTabs().map((tab) => [tab.id, tab] as const));
      const drag = tabDrag();
      const ids =
        drag !== undefined &&
        drag.sourceGroupId === p.groupId &&
        drag.order !== undefined
          ? drag.order
          : group().tabIds;
      return ids.flatMap((id) => {
        const tab = byId.get(id);
        return tab !== undefined ? [tab] : [];
      });
    };
    const paneTab = () =>
      windowTabs().find((tab) => tab.id === group().activeTabId);
    const paneActiveTab = (): Tab | undefined => {
      const tab = paneTab();
      return tab && !isPageTab(tab) ? tab : undefined;
    };
    const panePage = () => {
      const tab = paneTab();
      return tab && isPageTab(tab) ? tab : undefined;
    };
    const paneTarget = (): Backend | undefined => {
      backendsTick();
      tabTargets();
      const tab = paneActiveTab();
      return tab && !isReadOnlyTab(tab) ? app.backendForTab(tab) : undefined;
    };
    const host: EditorHostContext = {
      tabId: () => group().activeTabId,
      focused: () => paneFocused(),
    };
    // Same-kind tab switches retain the editor; no document releases its scene and controls.
    const paneEditorKind = () =>
      paneActiveTab()?.editorKind ?? GRAPH_EDITOR_KIND;
    const paneDescriptor = () => {
      editorsTick();
      return paneActiveTab() ? app.editors.get(paneEditorKind()) : undefined;
    };
    const [paneGraphStack, setPaneGraphStack] = createSolidSignal<
      readonly string[]
    >([]);
    createEffect(() => {
      const tab = paneActiveTab();
      if (!tab) {
        setPaneGraphStack([]);
        return;
      }
      setPaneGraphStack(tab.graphStack.get());
      const unsubscribe = tab.graphStack.subscribe((stack) =>
        setPaneGraphStack(stack),
      );
      onCleanup(unsubscribe);
    });
    const [viewMenu, setViewMenu] = createSolidSignal(false);
    const [lensMenu, setLensMenu] = createSolidSignal(false);
    const paneCanvasLens = () => {
      lenses();
      const tab = paneActiveTab();
      return app.lensRegistry.resolve(tab ? app.lensFor(tab.id) : undefined);
    };
    // The App inputs button counts the fields and previews App view shows.
    const [paneAppInputCount, setPaneAppInputCount] =
      createSolidSignal<number>();
    createEffect(() => {
      const tab = paneActiveTab();
      if (!tab || paneCanvasLens().id !== "exposure") {
        setPaneAppInputCount(undefined);
        return;
      }
      const count = (doc: typeof tab.store.doc) =>
        setPaneAppInputCount(
          exposedParameters(doc).length + exposedPreviews(doc).length,
        );
      count(tab.store.doc);
      onCleanup(tab.store.document.subscribe(count));
    });
    createEffect(() => {
      const viewOpen = viewMenu();
      const lensOpen = lensMenu();
      if (!viewOpen && !lensOpen) return;
      const insideControls = (event: Event): boolean =>
        event
          .composedPath()
          .some(
            (item) =>
              item instanceof Element &&
              item.matches(".canvas-view-controls") &&
              sectionElement.contains(item),
          );
      const close = (): void => {
        setViewMenu(false);
        setLensMenu(false);
      };
      const onPointerDown = (event: PointerEvent): void => {
        if (!insideControls(event)) close();
      };
      const onKeyDown = (event: KeyboardEvent): void => {
        if (
          event.key !== "Escape" ||
          document.querySelector("dialog[open]") !== null
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      };
      window.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("keydown", onKeyDown, true);
      onCleanup(() => {
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("keydown", onKeyDown, true);
      });
    });
    const paneWorkflowExecutions = (): readonly ExecutionState[] => {
      executions();
      const tab = paneActiveTab();
      return tab ? app.executionsForTab(tab) : [];
    };
    const paneMissingAssets = createMemo(() => {
      boundaryStateTick();
      backendsTick();
      problems();
      workflowDependenciesChanged();
      comparisonCompilesChanged();
      const tab = paneActiveTab();
      if (tab === undefined || isReadOnlyTab(tab)) return undefined;
      const missing = app.missingRunAssets(tab);
      return {
        ...missing,
        open: () => {
          app.activeTabId.set(tab.id);
          app.problemReveal.set(undefined);
          app.runProblems.set({ tabId: tab.id, document: tab.store.doc });
          setPanelOpen(app.panels, app.dock, "problems", "right", true);
        },
      };
    });
    const canSplitTab = (tab: Tab): boolean =>
      splitGroup(displayLayout(), p.groupId, "row", tab.id) !== displayLayout();
    const focusPane = (): void => {
      if (!paneFocused())
        updateSplitLayout((layout) => focusGroup(layout, p.groupId));
    };
    onMount(() => {
      // Minimap gestures stop propagation; focus before any control handles them.
      sectionElement.addEventListener("pointerdown", focusPane, true);
      onCleanup(() =>
        sectionElement.removeEventListener("pointerdown", focusPane, true),
      );
    });
    return (
      <section
        class="editor-group"
        data-testid="editor-group"
        data-group-id={p.groupId}
        data-focused={paneFocused() ? "true" : "false"}
        style={{
          ...(paneRect() !== undefined
            ? rectStyle(paneRect()!)
            : { display: "none" }),
          "--tab-drag-width":
            tabDrag() !== undefined ? `${tabDrag()!.width}px` : undefined,
        }}
        onFocusIn={focusPane}
        ref={sectionElement}
      >
        <div class="tab-strip">
          <WorkflowTabs
            tabs={groupTabs()}
            {...(shellTabs().some(isPageTab)
              ? { label: message("shell.pageTabs.open") }
              : {})}
            activeId={group().activeTabId}
            draggedId={
              tabDrag()?.sourceGroupId === p.groupId
                ? tabDrag()?.tabId
                : undefined
            }
            insertionIndex={
              tabDrag()?.sourceGroupId === p.groupId
                ? tabDrag()?.insertionIndex
                : undefined
            }
            dropIndex={
              tabDrag()?.targetStripId === p.groupId
                ? tabDrag()?.targetStripIndex
                : undefined
            }
            runState={(tab) => {
              executions();
              tabResultClears();
              return isPageTab(tab) ? "idle" : app.tabRunState(tab);
            }}
            isDirty={isDirty}
            isFrozen={(tab) => !isPageTab(tab) && isReadOnlyTab(tab)}
            tooltip={(tab) => {
              if (isPageTab(tab) || tab.execution === undefined)
                return undefined;
              executions();
              const status = app.store.get(tab.execution)?.status;
              return message("frozen.runTooltip", {
                state:
                  status === undefined
                    ? ""
                    : executionStatusLabel(status).toLocaleLowerCase(),
              });
            }}
            isShared={(tab) =>
              collabTabs().has(tab.id) ||
              boardForTab(tab.id)?.shared !== undefined
            }
            renderLeading={(tab) => (
              <Show
                when={collabTabs().get(tab.id) ?? boardForTab(tab.id)?.shared}
                keyed
              >
                {(entry) => <TabCollabDot entry={entry} />}
              </Show>
            )}
            setRoot={(root) => {
              stripElements.set(p.groupId, root);
              onCleanup(() => {
                if (stripElements.get(p.groupId) === root)
                  stripElements.delete(p.groupId);
              });
            }}
            onActivate={(event, tab) => activateTab(event, tab.id, p.groupId)}
            onClose={
              managedContext().kind === "workflow"
                ? redockCurrentWindow
                : closeTab
            }
            onRename={(tab, title) => app.renameTab(tab.id, title)}
            renameProblem={(tab) => documentNameProblems().get(tab.id)}
            clearRenameProblem={(tab) =>
              app.documentNameProblems.update((problems) => {
                const next = new Map(problems);
                next.delete(tab.id);
                return next;
              })
            }
            canRename={(tab) => {
              const board = boardForTab(tab.id);
              return board
                ? app.boards.canRename(board.id)
                : !isPageTab(tab) && ["graph", "app"].includes(tab.editorKind);
            }}
            renameName={(tab) => {
              const board = boardForTab(tab.id);
              return board ? board.name : tab.title;
            }}
            saveAsRequested={(tab) => saveAsRequest() === tab.id}
            clearSaveAsRequest={() => app.saveAsRequest.set(undefined)}
            onSaveAs={async (tab, title) => {
              const problem = await app.saveWorkflowAs(tab.id, title);
              // A popped-out window shows only its own workflow, and Save as replaces it with a new one.
              if (problem === undefined && managedContext().kind === "workflow")
                redockCurrentWindow();
              return problem;
            }}
            onDuplicate={(tab) => {
              if (isPageTab(tab)) return;
              void app.duplicateTab(tab.id).then((copy) => {
                if (!copy) return;
                updateSplitLayout((layout) => {
                  const source = findGroup(layout, p.groupId);
                  return source
                    ? moveTabToGroup(
                        layout,
                        copy.id,
                        p.groupId,
                        source.tabIds.indexOf(tab.id) + 1,
                      )
                    : layout;
                });
              });
            }}
            onCloseOthers={
              managedContext().kind === "primary"
                ? (tab) => closeOthers(tab, groupTabs())
                : undefined
            }
            onPointerDown={(event, tab) => beginTabDrag(tab, event, p.groupId)}
            onNew={() => app.createWorkflow()}
            newItems={[
              {
                label: message("templatesEntry.blank"),
                icon: Workflow,
                visible: true,
                get keys() {
                  return documentKeys("workflow.new");
                },
                onSelect: () => {
                  app.commands.get("workflow.new")!.run();
                },
              },
              {
                label: message("templatesEntry.fromTemplate"),
                icon: LayoutTemplate,
                get visible() {
                  backendsTick();
                  return activeBackend().templatesEnabled.get();
                },
                get keys() {
                  return documentKeys("workflow.openTemplateGallery");
                },
                onSelect: () => {
                  app.commands.get("workflow.openTemplateGallery")?.run();
                },
              },
              {
                label: message("templatesEntry.board"),
                icon: Images,
                get visible() {
                  settingsTick();
                  return app.commands.get("board.new") !== undefined;
                },
                get disabled() {
                  backendsTick();
                  return app.commands.get("board.new")?.enabled?.() === false;
                },
                get keys() {
                  return documentKeys("board.new");
                },
                onSelect: () => {
                  void app.commands.get("board.new")?.run();
                },
              },
            ]}
            canShare={(tab) => {
              if (isPageTab(tab)) {
                const board = boardForTab(tab.id);
                return (
                  board !== undefined &&
                  board.shared === undefined &&
                  backends().some(
                    (backend) =>
                      backend.baseUrl === board.baseUrl &&
                      backend.protocol === "dinkster",
                  )
                );
              }
              return (
                !isReadOnlyTab(tab) &&
                !collabTabs().has(tab.id) &&
                backends().some((backend) => backend.protocol === "dinkster")
              );
            }}
            onShare={(tab) => {
              app.activeTabId.set(tab.id);
              const subject = {
                icon: workflowTabIcon(tab, false),
                name: tab.title,
              };
              const notification = app.showTransientStatus(
                message("shell.share.sharing"),
                { tone: "info", persistent: true, subject },
              );
              const board = boardForTab(tab.id);
              const sharing = board
                ? app.boards.share(board.id).then(
                    () => undefined,
                    (reason: unknown) =>
                      failureMessage(reason, "The board could not be shared."),
                  )
                : app.shareActiveTab();
              void sharing.then((error) => {
                app.showTransientStatus(
                  error === undefined
                    ? message("shell.share.shared")
                    : message("shell.share.failed", { error }),
                  error === undefined
                    ? { subject }
                    : { tone: "error", persistent: true, subject },
                  notification,
                );
              });
            }}
            onPopOut={
              managedContext().kind === "primary"
                ? (tab) => {
                    if (!isPageTab(tab)) popOutWorkflow(tab);
                  }
                : undefined
            }
            showNew={paneFocused() && managedContext().kind === "primary"}
            panelId={splitPanelDomId(p.groupId)}
            onSplitRight={
              managedContext().kind === "primary"
                ? (tab) =>
                    updateSplitLayout((layout) =>
                      splitGroup(layout, p.groupId, "row", tab.id),
                    )
                : undefined
            }
            onSplitDown={
              managedContext().kind === "primary"
                ? (tab) =>
                    updateSplitLayout((layout) =>
                      splitGroup(layout, p.groupId, "column", tab.id),
                    )
                : undefined
            }
            canSplit={
              managedContext().kind === "primary"
                ? (tab) => !isPageTab(tab) && canSplitTab(tab)
                : undefined
            }
            onUnsplit={
              soleGroup()
                ? undefined
                : () =>
                    updateSplitLayout((layout) =>
                      dissolveGroup(layout, p.groupId),
                    )
            }
            targets={backends()}
            targetId={(tab) => {
              tabTargets();
              return isPageTab(tab) ? "" : app.backendForTab(tab).id;
            }}
            onSetTarget={(tab, id) => {
              const backend = backends().find(
                (candidate) => candidate.id === id,
              );
              if (backend) app.setTabTarget(tab.id, backend.id);
            }}
            previews={(tab) =>
              isPageTab(tab) ? undefined : tab.store.doc.previews
            }
            onSetPreviews={(tab, mode) => {
              if (isPageTab(tab) || isReadOnlyTab(tab)) return;
              app.dispatchTo(tab, {
                command: "workflow.setPreviews",
                params: { previews: mode },
              });
            }}
            imageStorageFloat16={(tab) =>
              !isPageTab(tab) && tab.store.doc.imageStorageFloat16 === true
            }
            onSetImageStorageFloat16={(tab, enabled) => {
              if (isPageTab(tab) || isReadOnlyTab(tab)) return;
              app.dispatchTo(tab, {
                command: "workflow.setImageStorageFloat16",
                params: { enabled },
              });
            }}
          />
          <Show when={multiBackend() && paneTarget()}>
            {(target) => (
              <ProductSelect
                context="tab-target"
                testId="tab-target"
                dataAttributes={{
                  "data-tooltip-label": message("shell.workflow.queueBackend"),
                }}
                ariaLabel={message("shell.workflow.queueBackend")}
                selectedId={target().id}
                options={backends().map((backend) => ({
                  id: backend.id,
                  label: backend.label,
                  value: backend.id,
                }))}
                onSelect={(option) => {
                  const tab = paneActiveTab();
                  if (tab) app.setTabTarget(tab.id, option.value);
                }}
              />
            )}
          </Show>
        </div>
        <div
          id={splitPanelDomId(p.groupId)}
          class="canvas-stage"
          role="tabpanel"
          aria-label={paneTab() ? undefined : message("shell.workflow.editor")}
          aria-labelledby={
            paneTab() ? workflowTabDomId(paneTab()!.id) : undefined
          }
          tabindex="0"
          onDragOver={(event) => {
            if (paneTab() || !event.dataTransfer?.types.includes("Files"))
              return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(event) => {
            if (paneTab() || !event.dataTransfer?.types.includes("Files"))
              return;
            event.preventDefault();
            if (event.dataTransfer.files.length !== 1) {
              app.showTransientStatus(
                "Drop exactly one workflow file at a time.",
                { tone: "error", persistent: true },
              );
              return;
            }
            const file = event.dataTransfer.files[0];
            if (file)
              void app.importWorkflowDrop(
                file,
                () =>
                  !paneTab() &&
                  document.querySelector('[aria-modal="true"]') === null,
              );
          }}
        >
          <Show
            when={panePage()}
            fallback={
              <>
                <Show
                  when={
                    managedContext().kind === "primary" &&
                    !paneTab() &&
                    detachedWorkflowIds().size === 0
                  }
                >
                  <ProductNoDocument
                    title={message("noDocument.title")}
                    hint={message("noDocument.drop")}
                    recentTitle={message("noDocument.recent")}
                    actions={
                      <>
                        <SharedProductButton
                          icon={Workflow}
                          onClick={() => void app.createWorkflow()}
                        >
                          {message("shell.workflow.new")}
                        </SharedProductButton>
                        <Show when={templatesAvailable()}>
                          <SharedProductButton
                            icon={LayoutTemplate}
                            onClick={() => openTemplates()}
                          >
                            {message("noDocument.template")}
                          </SharedProductButton>
                        </Show>
                        <SharedProductButton
                          icon={Library}
                          onClick={() =>
                            setPanelOpen(
                              app.panels,
                              app.dock,
                              "library",
                              "left",
                              true,
                            )
                          }
                        >
                          {message("noDocument.library")}
                        </SharedProductButton>
                      </>
                    }
                    recent={
                      recentDocuments().length > 0 ? (
                        <ProductList label={message("noDocument.recent")}>
                          <For each={recentDocuments()}>
                            {(entry) => (
                              <ProductListRow
                                title={entry.title}
                                leading={
                                  <ProductIcon
                                    icon={
                                      entry.kind === "board" ? Images : Workflow
                                    }
                                  />
                                }
                                trailing={runAge(entry.openedAt, now())}
                                onActivate={() =>
                                  void app.openRecentDocument(entry)
                                }
                              />
                            )}
                          </For>
                        </ProductList>
                      ) : undefined
                    }
                  />
                </Show>
                <Show
                  when={
                    managedContext().kind === "primary" &&
                    !paneActiveTab() &&
                    detachedWorkflowIds().size > 0
                  }
                >
                  <div
                    class="detached-workspace-state"
                    data-testid="detached-workspace-state"
                  >
                    <h2>{message("shell.workflow.detached.title")}</h2>
                    <p>{message("shell.workflow.detached.description")}</p>
                    <ProductButton
                      icon={Workflow}
                      variant="primary"
                      type="button"
                      onClick={() => app.createWorkflow()}
                    >
                      {message("shell.workflow.new")}
                    </ProductButton>
                  </div>
                </Show>
                <Show when={managedContext().kind === "workflow" && !paneTab()}>
                  <div
                    class="detached-workspace-state"
                    data-testid="detached-workflow-missing"
                  >
                    <h2>{message("shell.workflow.unavailable.title")}</h2>
                    <p>{message("shell.workflow.unavailable.description")}</p>
                    <ProductButton
                      icon={PanelTop}
                      type="button"
                      onClick={redockCurrentWindow}
                    >
                      {message("shell.window.moveToMain")}
                    </ProductButton>
                  </div>
                </Show>
                <Show when={paneFocused() && libraryError()}>
                  {(problem) => (
                    <div
                      class="canvas-library-error-banner dinkster-root"
                      data-testid="library-error-banner"
                    >
                      <ProductErrorBanner onDismiss={dismissLibraryError}>
                        {problem()}
                      </ProductErrorBanner>
                    </div>
                  )}
                </Show>
                <Show
                  when={
                    paneActiveTab()?.id === editFailure()?.tabId &&
                    editFailure()
                  }
                >
                  {(failure) => (
                    <div
                      class="canvas-library-error-banner dinkster-root"
                      data-testid="edit-error-banner"
                    >
                      <ProductErrorBanner
                        onDismiss={() => app.editFailure.set(undefined)}
                      >
                        {failure().message}
                      </ProductErrorBanner>
                    </div>
                  )}
                </Show>
                <Show when={paneActiveTab()}>
                  <div
                    class="canvas-stage-toolbar"
                    ref={(toolbar) => {
                      onMount(() => {
                        const stage = toolbar.parentElement!;
                        const measure = (): void => {
                          stage.style.setProperty(
                            "--canvas-toolbar-bottom",
                            `${toolbar.offsetTop + toolbar.offsetHeight}px`,
                          );
                        };
                        const observer = new ResizeObserver(measure);
                        observer.observe(toolbar);
                        measure();
                        onCleanup(() => observer.disconnect());
                      });
                    }}
                  >
                    <CanvasViewControls
                      drilled={
                        paneEditorKind() === GRAPH_EDITOR_KIND &&
                        paneGraphStack().length > 1
                      }
                      disabled={
                        !paneActiveTab() || isReadOnlyTab(paneActiveTab())
                      }
                      activeView={paneEditorKind()}
                      appViewEnabled={appViewEnabled()}
                      activeLens={paneCanvasLens()}
                      activeLensCount={paneAppInputCount()}
                      lenses={app.lensRegistry
                        .list()
                        .filter(
                          (lens) => lens.id !== "exposure" || exposureEnabled(),
                        )}
                      viewMenuOpen={viewMenu()}
                      lensMenuOpen={lensMenu()}
                      onToggleViewMenu={() => {
                        setLensMenu(false);
                        setViewMenu((open) => !open);
                      }}
                      onToggleLensMenu={() => {
                        setViewMenu(false);
                        setLensMenu((open) => !open);
                      }}
                      onSelectView={(kind) => {
                        const tab = paneActiveTab();
                        if (tab) app.setTabEditorKind(tab.id, kind);
                        setViewMenu(false);
                      }}
                      onSelectLens={(id) => {
                        const tab = paneActiveTab();
                        if (tab)
                          app.setLens(
                            tab.id,
                            id as import("./data-lens.js").CanvasLens,
                          );
                        setLensMenu(false);
                      }}
                    />
                    <For each={extensionToolbarPanels()}>
                      {(panel) => (
                        <div
                          class="extension-toolbar-panel"
                          data-testid={`extension-toolbar-panel-${panel.id}`}
                        >
                          <HostUiProviderHost
                            owner={`extension-toolbar:${panel.id}`}
                            provider={panel.provider}
                            surface="toolbar"
                            data={{ panel: panel.id, slot: panel.slot }}
                            commands={app.commands}
                            replaceProblems={(owner, diagnostics) =>
                              app.replaceProblems(owner, diagnostics)
                            }
                            errorText="Unable to render extension toolbar panel."
                          />
                        </div>
                      )}
                    </For>
                    {/* Keyed on the tab id, not the tab object: a tab-store update
                that replaces the Tab object for the SAME id (e.g. an
                execution event) must not remount the control and discard
                its transient popover state. A real tab switch (new id)
                still remounts. The inner Show resolves the live tab object
                reactively. */}
                    <Show
                      when={
                        paneEditorKind() === GRAPH_EDITOR_KIND &&
                        !paneActiveTab()?.readOnlyDocument
                          ? paneActiveTab()?.id
                          : undefined
                      }
                      keyed
                    >
                      {(_tabId) => (
                        <Show when={paneActiveTab()}>
                          {(tab) => (
                            <WorkflowQueueControl
                              onCancel={(ref) => {
                                void app.cancelExecution(ref);
                              }}
                              cancelling={cancelling()}
                              nodeTitle={runtimeNodeTitle}
                              thumbnail={(entry) => (
                                <Show when={!runIsPending(entry)}>
                                  <ExecutionSquare
                                    execution={entry}
                                    assetUrl={(digest) =>
                                      app.assetUrlForExecution(
                                        entry.ref,
                                        digest,
                                      )
                                    }
                                    values={
                                      (backendsTick(),
                                      app.valuesForExecution(entry.ref))
                                    }
                                  />
                                </Show>
                              )}
                              owner={{
                                id: tab().id,
                                title: tab().title,
                                lineage: tab().store.doc.lineage,
                              }}
                              executions={paneWorkflowExecutions()}
                              missingAssets={paneMissingAssets()}
                              canQueue={
                                (backendsTick(),
                                !app.isOlderPage(tab()) &&
                                  app.registryForTab(tab()) !== undefined &&
                                  (app.backendForTab(tab()).id !== "local" ||
                                    (!localUpdating() &&
                                      (!homeRecovery ||
                                        homeRecovery.state() === "ready"))))
                              }
                              blockedReason={
                                (backendsTick(),
                                app.engineOffReason(
                                  tab(),
                                  message,
                                  app.backendForTab(tab()).id === "local" &&
                                    localUpdating(),
                                ))
                              }
                              runControl={(runButton) => (
                                <Show
                                  when={
                                    (backendsTick(),
                                    tab().execution === undefined
                                      ? (app
                                          .backendForTab(tab())
                                          .supervisor.get() ??
                                        (app.backendForTab(tab()).id ===
                                          "local" && homeRecovery
                                          ? {
                                              protocol: 1 as const,
                                              state: "starting" as const,
                                            }
                                          : undefined))
                                      : undefined)
                                  }
                                  fallback={runButton()}
                                >
                                  {(status) => (
                                    <EngineRunControl
                                      status={status()}
                                      baseUrl={app.backendForTab(tab()).baseUrl}
                                      recovery={
                                        app.backendForTab(tab()).id === "local"
                                          ? homeRecovery?.state()
                                          : undefined
                                      }
                                      updating={
                                        app.backendForTab(tab()).id ===
                                          "local" && localUpdating()
                                      }
                                      catalogPending={
                                        (backendsTick(),
                                        !app.isOlderPage(tab()) &&
                                          app
                                            .backendForTab(tab())
                                            .schemaState.get().status !==
                                            "ready")
                                      }
                                      onOpenInstallation={
                                        props.shell &&
                                        status().role === "home" &&
                                        status().open &&
                                        app.backendForTab(tab()).baseUrl === ""
                                          ? () =>
                                              props.shell!.showProjects({
                                                installationRoot:
                                                  status().open!.root,
                                              })
                                          : undefined
                                      }
                                      onRestart={async () => {
                                        await app.restartEngine(
                                          app.backendForTab(tab()),
                                        );
                                      }}
                                    >
                                      {runButton()}
                                    </EngineRunControl>
                                  )}
                                </Show>
                              )}
                              hideRunList={
                                (app.backendForTab(tab()).id !== "local" ||
                                  !localUpdating()) &&
                                engineGate(tab())?.state === "failed"
                              }
                              onQueue={
                                tab().execution === undefined
                                  ? () => {
                                      void app.queue(tab());
                                    }
                                  : undefined
                              }
                              onOpenExecution={(ref) => {
                                void app.openExecutionView(ref);
                              }}
                            />
                          )}
                        </Show>
                      )}
                    </Show>
                  </div>
                </Show>
                <Show
                  when={paneDescriptor()}
                  keyed
                  fallback={
                    <Show when={paneActiveTab()}>
                      <div class="editor-unavailable">
                        <ProductEmptyState
                          tone="error"
                          testId="editor-missing"
                          title={message("shell.editor.missing", {
                            kind: paneEditorKind(),
                          })}
                        />
                      </div>
                      <ProductScrollbar />
                    </Show>
                  }
                >
                  {(editor) => editor.component(host)}
                </Show>
              </>
            }
          >
            {(page) => <PageTabPanel host={app.pages} tab={page()} />}
          </Show>
        </div>
      </section>
    );
  };

  const appMenu = () => (
    <DinksterAppMenu
      commands={app.commands}
      keybindings={app.keybindings}
      disabled={props.projectOpening === true}
      invalidationSignals={() => [
        activeLocale,
        app.settings.changed,
        app.canvasBridge,
        app.tabs,
        app.activeTabId,
        app.backendsTick,
        ...(app.activeTab() ? [app.activeTab()!.store.document] : []),
      ]}
      account={accountMenuActions}
    />
  );

  const fieldStrings = createMemo(() =>
    Object.fromEntries(
      Object.keys(defaultProductStrings)
        .filter((key) => key.startsWith("field"))
        .map((key) => [key, message(`fieldSide.${key}`)]),
    ),
  );
  return (
    <ProductStringsProvider strings={fieldStrings()}>
      <ProductSpellcheckProvider enabled={textSpellcheck()}>
        <Show
          when={nativePanelDescriptor()}
          keyed
          fallback={
            <Show when={managedContext().kind === "panel"}>
              <section
                class="native-panel-window native-panel-window-missing"
                data-testid="native-panel-window-missing"
                ref={shellEl}
              >
                <Show when={servicesLabel()}>
                  <header class="native-panel-window-header">
                    <div class="topbar-group">
                      <BrandMark symbol />
                      <ServicesBadge />
                    </div>
                  </header>
                </Show>
                <h1>{message("shell.panel.unavailable.title")}</h1>
                <p>{message("shell.panel.unavailable.description")}</p>
                <ProductButton
                  icon={PanelTop}
                  type="button"
                  data-testid="redock-window"
                  onClick={redockCurrentWindow}
                >
                  {message("shell.window.moveToMain")}
                </ProductButton>
              </section>
            </Show>
          }
        >
          {(panel) => (
            <section
              class="native-panel-window"
              data-testid="native-panel-window"
              data-panel={panel.id}
              ref={shellEl}
            >
              <header class="native-panel-window-header">
                <Show when={servicesLabel()}>
                  <div class="topbar-group">
                    <BrandMark symbol />
                    <ServicesBadge />
                  </div>
                </Show>
                <h1>
                  {panel.title}
                  <Show when={activePanelIndicator(panel)} keyed>
                    {(indicator) => (
                      <PanelIndicatorBadge indicator={indicator} />
                    )}
                  </Show>
                </h1>
                <ProductButton
                  icon={PanelTop}
                  variant="ghost"
                  size="compact"
                  type="button"
                  class="shell-panel-header-action"
                  data-testid="redock-window"
                  onClick={redockCurrentWindow}
                >
                  {message("shell.window.moveToMain")}
                </ProductButton>
              </header>
              <div class="native-panel-window-content">
                {panel.component({
                  placement: "window",
                  requestClose: redockCurrentWindow,
                })}
              </div>
              <ProductScrollbar />
            </section>
          )}
        </Show>
        <Show when={managedContext().kind !== "panel"}>
          <div
            class="shell"
            aria-busy={props.projectOpening === true}
            ref={(el) => {
              shellEl = el;
            }}
          >
            <ModelReviewDialogs app={app} />
            <MachineSignInDialog session={account} />
            <Show when={pendingClose()} keyed>
              {(pending) => (
                <ProductConfirmationDialog
                  title={message("shell.close.title", { title: pending.title })}
                  consequence={message("shell.close.consequence")}
                  modalId="close-tab"
                  testId="close-tab-dialog"
                  intent="remove"
                  actionIcon={Trash2}
                  actionLabel={message("shell.close.discard")}
                  onCancel={() => setPendingClose(undefined)}
                  onConfirm={confirmPendingClose}
                />
              )}
            </Show>
            <Show when={pendingCloseOthers()} keyed>
              {(pending) => (
                <ProductConfirmationDialog
                  title={message("shell.close.othersTitle", {
                    count: pending.length,
                  })}
                  consequence={message("shell.close.othersConsequence", {
                    count: pending.filter(isDirty).length,
                  })}
                  modalId="close-other-tabs"
                  testId="close-other-tabs-dialog"
                  items={pending.filter(isDirty).map((tab) => ({
                    name: tab.title,
                    outcome: message("shell.close.unsaved"),
                  }))}
                  intent="remove"
                  actionIcon={Trash2}
                  actionLabel={message("shell.close.discard")}
                  onCancel={() => setPendingCloseOthers(undefined)}
                  onConfirm={confirmCloseOthers}
                />
              )}
            </Show>
            <h1 class="visually-hidden">{message("shell.applicationTitle")}</h1>
            <ProductWindowToolbar
              title={message("shell.applicationControls")}
              platform="linux"
              service={servicesLabel()}
              serviceKind={servicesKind()}
              brand={
                <>
                  <Show when={!logoInLeftBar()}>{appMenu()}</Show>
                  <Show when={managedContext().kind === "primary"}>
                    {/* Until the library names the project, the button is the folder alone. */}
                    <Show
                      when={projectName()}
                      keyed
                      fallback={
                        <ProductIconButton
                          label={message("shell.panel.projects.title")}
                          icon={FolderOpen}
                          data-testid="projects-button"
                          data-tooltip-label={message(
                            "shell.panel.projects.title",
                          )}
                          data-tooltip-detail={message(
                            "shell.panel.projects.description",
                          )}
                          onClick={() => openProjects(false)}
                        />
                      }
                    >
                      {(name) => (
                        <ProductProjectMenu
                          name={name}
                          projects={projectList()
                            .page.value()
                            ?.filter(
                              (project) => project.id !== activeProjectId(),
                            )}
                          failed={projectList().page.error() !== undefined}
                          onOpen={readProjectList}
                          onSwitch={switchProject}
                          onOpenWindow={openProjectWindow}
                          onAllProjects={() => openProjects(false)}
                          onNewProject={() => openProjects(true)}
                        />
                      )}
                    </Show>
                  </Show>
                </>
              }
              navigation={
                <>
                  <ProductIconButton
                    label={navigationLabel(-1)}
                    icon={ArrowLeft}
                    data-testid="navigation-back"
                    disabled={navigationPlace(-1) === undefined}
                    onClick={() => areaNavigation.go(-1)}
                  />
                  <ProductIconButton
                    label={navigationLabel(1)}
                    icon={ArrowRight}
                    data-testid="navigation-forward"
                    disabled={navigationPlace(1) === undefined}
                    onClick={() => areaNavigation.go(1)}
                  />
                </>
              }
              search={
                <UniversalSearchTrigger
                  disabled={props.projectOpening === true}
                  shortcut={searchShortcut()}
                  open={searchOpen()}
                  onOpen={() => app.searchOpen.set(true)}
                />
              }
              actions={(narrow) => (
                <>
                  <RunActivityControl
                    executions={(executions(), app.executionList())}
                    title={(entry) => app.tabTitleFor(entry.ref)}
                    cancelling={cancelling()}
                    onCancel={(entry) => {
                      void app.cancelExecution(entry.ref);
                    }}
                    onOpenList={() => {
                      setRunScope("all");
                      setPanelOpen(app.panels, app.dock, "runs", "right", true);
                    }}
                  />
                  <Show when={managedContext().kind === "workflow"}>
                    <ProductWindowAction
                      label={message("shell.window.moveToMain")}
                      icon={PanelTop}
                      data-testid="redock-workflow"
                      onClick={redockCurrentWindow}
                    />
                  </Show>
                  <ProductIconButton
                    disabled={props.projectOpening}
                    label={message("shell.panel.workspace.title")}
                    icon={Users}
                    data-testid="collab-button"
                    data-tooltip-label={message("shell.panel.workspace.title")}
                    data-tooltip-detail={message(
                      "shell.panel.workspace.description",
                    )}
                    onClick={() => app.modalPanel.set("collab")}
                  />
                  <span class="app-layout-menu" ref={layoutMenu}>
                    <ProductMenu
                      label={message("command.layout.customize")}
                      icon={SlidersHorizontal}
                      attention={narrow() ? railAttention() : undefined}
                      items={layoutMenuItems(narrow())}
                    />
                  </span>
                  <Show when={!narrow()}>
                    <ProductIconButton
                      label={message("shell.toggle.leftPanel")}
                      icon={() => (
                        <ShellRegionIcon region="left" active={leftOpen()} />
                      )}
                      data-testid="left-panel-toggle"
                      data-tooltip-label={message("shell.toggle.leftPanel")}
                      aria-pressed={leftOpen()}
                      disabled={leftPanels().length === 0}
                      onClick={toggleLeftRegion}
                    />
                    <ProductIconButton
                      label={message("shell.toggle.bottomPanel")}
                      icon={() => (
                        <ShellRegionIcon
                          region="bottom"
                          active={bottomOpen()}
                        />
                      )}
                      data-testid="bottom-panel-toggle"
                      data-tooltip-label={message("shell.toggle.bottomPanel")}
                      aria-pressed={bottomOpen()}
                      disabled={bottomZonePanels().length === 0}
                      onClick={toggleBottomRegion}
                    />
                    <ProductIconButton
                      label={
                        railIndicator() === undefined
                          ? message("shell.toggle.rightRail")
                          : message("shell.toggle.rightRailWithStatus", {
                              status: railIndicator()!.label,
                            })
                      }
                      icon={() => (
                        <>
                          <ShellRegionIcon region="right" active={railOpen()} />
                          <Show when={railIndicator()} keyed>
                            {(indicator) => (
                              <PanelIndicatorBadge indicator={indicator} />
                            )}
                          </Show>
                        </>
                      )}
                      data-testid="rail-toggle"
                      data-tooltip-label={message("shell.toggle.rightRail")}
                      aria-pressed={railOpen()}
                      onClick={() => setRegionOpen("right", !railOpen())}
                    />
                  </Show>
                </>
              )}
            />
            <Show when={searchOpen()}>
              <UniversalSearch app={app} />
            </Show>
            <Show when={nodeInstallRequest()} keyed>
              {(request) => <NodeInstallPrompt app={app} request={request} />}
            </Show>
            <Show
              when={
                nodeInstallRequest() === undefined && modalPanel() === ""
                  ? projectNeedsReview()
                  : undefined
              }
              keyed
            >
              {(review) => (
                <Show
                  when={
                    review.changes.length === 0 ||
                    !isProjectBackend(review.backend.baseUrl, review.project.id)
                  }
                >
                  <ProjectNeedsPrompt app={app} review={review} />
                </Show>
              )}
            </Show>

            {/* ModalHost: actuates the 'modal' placement (docs/shell.md). ONE
          modal at a time, hosted by a native <dialog> opened with
          showModal(), which supplies the modal behaviors for free: initial
          focus moves inside, the background becomes inert (focus cannot
          reach it), Escape requests close (the native 'cancel' -> 'close'
          path), and closing restores focus to the opener. A body that must
          swallow keys - e.g. the settings keybinding capture - calls
          preventDefault on the keydown, which suppresses the native close
          request. The host owns the chrome (::backdrop, title, close
          button); a keyed Show remounts the body per panel, so opening IS
          the reset. aria-modal is redundant on a modal <dialog> but set
          explicitly because CanvasHost gates canvas shortcuts on
          [aria-modal="true"]. */}
            <Show when={modalDescriptor()} keyed>
              {(panel) => {
                return (
                  <ModalSurface
                    title={panel.title}
                    {...(panel.ariaLabel !== undefined
                      ? { ariaLabel: panel.ariaLabel }
                      : {})}
                    modalId={panel.id}
                    onRequestClose={closeModal}
                    headerActions={
                      <Show when={panel.id === "settings"}>
                        <ProductIconButton
                          label={message("settingsDialog.openAsTab")}
                          icon={PanelTop}
                          onClick={() => {
                            closeModal();
                            app.pages.open("settings");
                          }}
                        />
                      </Show>
                    }
                  >
                    {panel.component({
                      placement: "modal",
                      requestClose: closeModal,
                    })}
                  </ModalSurface>
                );
              }}
            </Show>

            <div
              class="body"
              inert={props.projectOpening === true}
              ref={bodyElement}
              onPointerDown={beginPanelDrag}
            >
              <IconBar
                hidden={!activityBarVisible()}
                logo={logoInLeftBar() ? appMenu : undefined}
                account={<AccountControl session={account} rail />}
                onSettings={() => app.commands.get("settings.open")?.run()}
              >
                <For each={dockPanels()}>
                  {(panel) => (
                    <ActivityBarButton
                      icon={panel.icon}
                      label={panel.title}
                      accessibleName={panel.ariaLabel ?? panel.title}
                      tooltip={panel.description ?? panel.title}
                      pressed={sidebarPressed(panel.id)}
                      panelId={panel.id}
                      testId={panel.toggleTestId}
                      onActivate={() => {
                        tooltips.hide();
                        toggleSidebarPanel(panel.id);
                      }}
                    />
                  )}
                </For>
              </IconBar>
              <Show when={paintedDockWidth() > 0}>
                <aside
                  class="dock-panel"
                  data-testid="dock-panel"
                  data-active-panel={leftActiveId()}
                  aria-label={message("shell.primaryDockPanels")}
                  style={{
                    width: `${Math.max(0, paintedDockWidth() - 6)}px`,
                    "min-width": "0",
                    "margin-right": `${Math.min(0, paintedDockWidth() - 6)}px`,
                    "--panel-content-width": `${renderedDockWidth() || dockWidth()}px`,
                    "--panel-content-opacity": dockContentProgress(),
                    "--panel-content-offset": `${-productMotion.panelOffset * (1 - dockContentProgress())}px`,
                  }}
                >
                  <DockZoneHost
                    zone="left"
                    drag={panelDrag()}
                    onDragTabFit={(fit) => updatePanelDragTabFit?.(fit)}
                    titleOnly={activityBarVisible()}
                    ariaLabel={message("shell.primaryDockPanels")}
                    sections={zoneSections("left")}
                    split={zoneSplit("left")}
                    onActivate={(id) => {
                      setPanelOpen(app.panels, app.dock, id, "left", true);
                    }}
                    onSplitChange={(split) => app.dock.setSplit("left", split)}
                    onRequestClose={() => closeZone("left")}
                    onOpenWindow={(id) => popOutPanel(id, "dock")}
                    onFloat={floatPanel}
                  />
                  <ShellResizeHandle
                    region="left"
                    label={message("shell.resize.primaryDockPanels")}
                    value={renderedDockWidth()}
                    min={REGION_SIZE_BOUNDS.left.min}
                    max={maximumRegionSize("left")}
                    testId="dock-resize"
                    onPointerDown={beginResize("left", 1)}
                    onResize={resizeFromKeyboard("left")}
                  />
                </aside>
              </Show>
              <main class="canvas-pane">
                <div
                  class="editor-split-region"
                  data-testid="editor-split-region"
                  data-opening={props.projectOpening === true ? "" : undefined}
                  data-grid={
                    (settingsTick(),
                    app.settings.get<boolean>("canvas.grid.visible"))
                      ? ""
                      : undefined
                  }
                  ref={setRegionElement}
                  style={{
                    "--canvas-fixes-width": `calc(${regionSize().width}px - var(--dinkster-space-24))`,
                    "--canvas-grid-spacing": `${canvasPaintTokens.grid.spacing}px`,
                    "--canvas-grid-radius": `${canvasPaintTokens.grid.dotRadius}px`,
                  }}
                >
                  <For each={paneList()}>
                    {(pane) => <EditorGroupPane groupId={pane.id} />}
                  </For>
                  {/* Index, not For: recomputed rects must move the existing
                divider elements (pointer capture and focus live on them)
                rather than recreate them. */}
                  <Index each={regionRects().dividers}>
                    {(divider) => (
                      <div
                        class="editor-split-divider panel-resize-handle"
                        data-testid="editor-split-divider"
                        role="separator"
                        tabindex="0"
                        aria-label={message("shell.resize.editorGroups")}
                        aria-orientation={
                          divider().direction === "row"
                            ? "vertical"
                            : "horizontal"
                        }
                        aria-valuemin={Math.round(SPLIT_RATIO_MIN * 100)}
                        aria-valuemax={Math.round(SPLIT_RATIO_MAX * 100)}
                        aria-valuenow={Math.round(divider().ratio * 100)}
                        data-direction={divider().direction}
                        style={rectStyle(divider().rect)}
                        onPointerMove={positionResizeGrip}
                        onPointerDown={(event) =>
                          beginDividerDrag(divider(), event)
                        }
                        onKeyDown={(event) =>
                          onDividerKeyDown(divider(), event)
                        }
                      />
                    )}
                  </Index>
                  <Show when={dropPreviewRect()}>
                    {(rect) => (
                      <div
                        class="editor-split-drop-preview"
                        data-testid="split-drop-preview"
                        style={rectStyle(rect())}
                      />
                    )}
                  </Show>
                  <AppToasts
                    app={app}
                    tab={activeTab}
                    problems={problemsIndicator}
                    openProblems={() =>
                      setPanelOpen(
                        app.panels,
                        app.dock,
                        "problems",
                        "right",
                        true,
                      )
                    }
                  />
                </div>
                <Show when={bottomOpen()}>
                  <section
                    class="bottom-panel"
                    data-testid="bottom-panel"
                    data-active-panel={bottomActiveId()}
                    style={{ height: `${renderedBottomHeight()}px` }}
                  >
                    <ShellResizeHandle
                      region="bottom"
                      label={message("shell.resize.bottomPanels")}
                      value={renderedBottomHeight()}
                      min={REGION_SIZE_BOUNDS.bottom.min}
                      max={maximumRegionSize("bottom")}
                      testId="bottom-resize"
                      onPointerDown={beginResize("bottom", -1)}
                      onResize={resizeFromKeyboard("bottom")}
                    />
                    <DockZoneHost
                      zone="bottom"
                      drag={panelDrag()}
                      onDragTabFit={(fit) => updatePanelDragTabFit?.(fit)}
                      ariaLabel={message("shell.bottomPanels")}
                      sections={zoneSections("bottom")}
                      split={zoneSplit("bottom")}
                      onActivate={(id) => {
                        setPanelOpen(app.panels, app.dock, id, "bottom", true);
                      }}
                      onSplitChange={(split) =>
                        app.dock.setSplit("bottom", split)
                      }
                      onRequestClose={() => closeZone("bottom")}
                      onOpenWindow={(id) => popOutPanel(id, "bottom")}
                      onFloat={floatPanel}
                    />
                  </section>
                </Show>
              </main>

              <Show when={paintedRailWidth() > 0}>
                <aside
                  class="rail"
                  aria-label={message("shell.inspectorPanels")}
                  style={{
                    width: `${Math.max(0, paintedRailWidth() - 6)}px`,
                    "margin-left": `${Math.min(0, paintedRailWidth() - 6)}px`,
                    "--panel-content-width": `${renderedRailWidth() || railWidth()}px`,
                    "--panel-content-opacity": railContentProgress(),
                    "--panel-content-offset": `${productMotion.panelOffset * (1 - railContentProgress())}px`,
                  }}
                >
                  <ShellResizeHandle
                    region="right"
                    label={message("shell.resize.inspectorPanels")}
                    value={renderedRailWidth()}
                    min={REGION_SIZE_BOUNDS.right.min}
                    max={maximumRegionSize("right")}
                    testId="rail-resize"
                    onPointerDown={beginResize("right", -1)}
                    onResize={resizeFromKeyboard("right")}
                  />
                  {/* requestClose must be idempotent (SurfaceContext contract):
              setOpen(false), never a toggle - a retained or repeated call
              must not reopen the zone. */}
                  <DockZoneHost
                    zone="right"
                    drag={panelDrag()}
                    onDragTabFit={(fit) => updatePanelDragTabFit?.(fit)}
                    ariaLabel={message("shell.inspectorPanels")}
                    sections={zoneSections("right")}
                    split={zoneSplit("right")}
                    onActivate={(id) => app.dock.activate("right", id)}
                    onSplitChange={(split) => app.dock.setSplit("right", split)}
                    onRequestClose={closeRail}
                    onOpenWindow={(id) => popOutPanel(id, "rail")}
                    onFloat={floatPanel}
                  />
                </aside>
              </Show>
            </div>

            <Show when={catalogSetupRequested()}>
              <EditorFirstRunSetup
                backendUrl={activeBackend().baseUrl}
                requested
                onComplete={() => {
                  app.nodeCatalogSetupRequested.set(false);
                  void app.refreshBackendSchemas(activeBackend());
                }}
              />
            </Show>
            <Show when={panelDrag()}>
              {(drag) => {
                const descriptor = () => app.panels.get(drag().panelId);
                return (
                  <PanelDragOverlay
                    drag={drag()}
                    ghostTitle={descriptor()?.title ?? drag().panelId}
                    ghostIcon={descriptor()?.icon}
                  />
                );
              }}
            </Show>
            <Show when={tabDrag()}>
              {(drag) => (
                <TabDragGhost
                  title={drag().title}
                  icon={drag().icon}
                  x={drag().x}
                  y={drag().y}
                  refused={drag().refused}
                />
              )}
            </Show>

            <Show
              when={
                !panelDrag()?.started && tabDrag() === undefined
                  ? tooltip()
                  : undefined
              }
            >
              {(tip) => <ShellTooltip tip={tip()} />}
            </Show>
            <StatusBar
              app={app}
              backend={activeBackend}
              tab={activeTab}
              problems={problemsIndicator}
              recovery={homeRecovery}
              updating={localUpdating}
              setupStatus={setupStatus}
              visible={statusBarVisible}
              placement={placementStatus}
              context={() => {
                const tab = activeTab();
                const view = selectionContext();
                const selected = app.canvasSelection.get();
                if (
                  tab === undefined ||
                  (tab.editorKind !== undefined &&
                    tab.editorKind !== GRAPH_EDITOR_KIND) ||
                  view === undefined
                )
                  return undefined;
                return message("shell.status.workflowContext", {
                  count: Object.keys(view.doc.graphs[view.graphId]?.nodes ?? {})
                    .length,
                  selected: selected.nodes.length,
                });
              }}
              openPanel={(id) => {
                if (id === "memory")
                  setResourcesBackend({ id: activeBackend().id });
                if (id === "backends")
                  setBackendsFocus({ id: activeBackend().id });
                setPanelOpen(
                  app.panels,
                  app.dock,
                  id,
                  id === "problems" ? "right" : "left",
                  true,
                );
              }}
              openRuns={() => {
                setRunScope("workflow");
                setPanelOpen(app.panels, app.dock, "runs", "right", true);
              }}
              openAppLog={() => {
                setAppLogRequest((token) => (token ?? 0) + 1);
                setPanelOpen(app.panels, app.dock, "logs", "bottom", true);
              }}
              extensions={
                <For each={statusTrailingContributions()}>
                  {(contribution) => (
                    <span
                      class="host-ui-contribution"
                      data-host-ui-contribution={contribution.id}
                    >
                      <HostUiProviderHost
                        owner={contributionProblemsOwner(contribution)}
                        provider={contribution.provider}
                        data={
                          {
                            connectionId: activeBackend().id,
                            connectionLabel: activeBackend().label,
                            connectionStatus: statusOf(activeBackend()),
                            schemaCount: schemaCountOf(activeBackend()) ?? null,
                          } satisfies Json
                        }
                        commands={app.commands}
                        replaceProblems={(owner, diagnostics) =>
                          app.replaceProblems(owner, diagnostics)
                        }
                      />
                    </span>
                  )}
                </For>
              }
            />
          </div>

          <For each={floatingPanels()}>
            {(panel, index) => (
              <FloatingPanelHost
                panel={panel}
                index={index()}
                onDock={() => returnPanel(panel.id, panel.placement)}
                onOpenWindow={
                  panel.allowedPlacements.includes("window")
                    ? () =>
                        popOutPanel(
                          panel.id,
                          panel.placement === "bottom"
                            ? "bottom"
                            : panel.placement === "rail"
                              ? "rail"
                              : "dock",
                        )
                    : undefined
                }
              />
            )}
          </For>
        </Show>
      </ProductSpellcheckProvider>
    </ProductStringsProvider>
  );
}

/**
 * A shared tab's strip indicator. Its OWN subscription to the session's
 * status signal: membership changes replace the collabTabs map, but status
 * transitions (connected -> reconnecting -> closed) mutate the session in
 * place and would otherwise never rerender the dot.
 */
function TabCollabDot(props: {
  entry: { readonly session: Pick<SharedDocumentSession, "status"> };
}) {
  const message = useAppMessage();
  const status = useSignal(props.entry.session.status);
  return (
    <span
      class="tab-collab"
      data-testid="tab-collab"
      data-status={status()}
      aria-label={message("shell.sharedSession", { status: status() })}
      data-tooltip-label={message("shell.sharedSession", { status: status() })}
      tabindex="0"
    />
  );
}

function outputIterationGroup(
  runtimeId: string,
  workflowLabel: string,
): { readonly key: string; readonly label: string } {
  const iterations =
    parseDinksterRuntimePath(runtimeId)?.flatMap((segment) =>
      segment.iteration === undefined
        ? []
        : [{ nodeId: segment.nodeId, iteration: segment.iteration }],
    ) ?? [];
  if (iterations.length === 0) return { key: "workflow", label: workflowLabel };
  return {
    key: JSON.stringify(iterations),
    label: iterations
      .map((segment) => `${segment.nodeId} - item ${segment.iteration + 1}`)
      .join(" / "),
  };
}

/**
 * Opens a saved file the viewer does not show, such as text, in a new browser
 * tab. The engine serves assets as plain bytes, so the file is read and
 * handed to the tab typed by its recorded media type.
 */
async function openSavedFile(url: string, mediaType: string): Promise<void> {
  // Opened before the read, while the click still allows a new tab.
  const tab = window.open("", "_blank");
  if (tab === null) return;
  tab.opener = null;
  try {
    const response = await fetchRequest(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = new Blob([await response.arrayBuffer()], { type: mediaType });
    const objectUrl = URL.createObjectURL(blob);
    tab.location.href = objectUrl;
    // The tab plays from the object URL, so it is released only once the tab closes.
    const watch = setInterval(() => {
      if (!tab.closed) return;
      clearInterval(watch);
      URL.revokeObjectURL(objectUrl);
    }, 5000);
  } catch {
    tab.location.href = url;
  }
}

/** A saved file's short kind, as its tile's label: "WAV", "MP4". */
const fileExtension = (file: {
  readonly name: string;
  readonly virtualPath: string;
  readonly mediaType: string;
}): string => {
  const name = file.name || file.virtualPath;
  const dot = name.lastIndexOf(".");
  return (
    dot > 0 ? name.slice(dot + 1) : (file.mediaType.split("/").at(-1) ?? "")
  )
    .slice(0, 5)
    .toUpperCase();
};

/** A finished run's pictures and saved files, followed by its actions and facts. */
function Outputs(props: {
  app: AppState;
  execution: ExecutionState;
  source?: {
    values: DinksterValuesClient;
  };
  chosen: JSX.Element;
}) {
  const message = useAppMessage();
  const backendTick = useSignal(props.app.backendsTick);
  const [viewerIndex, setViewerIndex] = createSolidSignal<number>();
  const [failed, setFailed] = createSolidSignal<ReadonlySet<string>>(new Set());
  const currentExecutionKey = createMemo(() => props.execution.key);
  const values = () => {
    backendTick();
    return (
      props.source?.values ?? props.app.valuesForExecution(props.execution.ref)
    );
  };
  createEffect(() => {
    currentExecutionKey();
    setViewerIndex(undefined);
    setFailed(new Set<string>());
  });
  const images = createMemo(() =>
    executedImageInventory(props.execution, {
      assetUrlForExecution: (ref, digest) =>
        props.app.assetUrlForExecution(ref, digest),
      values: values(),
    }),
  );
  const imageGroups = createMemo(() => {
    const groups = new Map<
      string,
      {
        readonly label: string;
        readonly images: {
          readonly image: ExecutedImage;
          readonly index: number;
        }[];
      }
    >();
    for (const [index, image] of images().slice(0, 4).entries()) {
      const { key, label } = outputIterationGroup(
        image.runtimeId,
        "Workflow outputs",
      );
      const group = groups.get(key) ?? { label, images: [] };
      group.images.push({ image, index });
      groups.set(key, group);
    }
    return [...groups.values()];
  });
  const provenance = (): ExecutionOutputProvenance => {
    backendTick();
    return executionOutputProvenance(
      props.execution,
      props.app.backendFor(props.execution.ref.connection),
      props.app.backends.get().length > 1,
    );
  };
  const markFailed = (key: string): void => {
    setFailed((current) => new Set(current).add(key));
  };
  const emptyState = (): { readonly state: string; readonly title: string } => {
    if (
      props.execution.status === "queued" ||
      props.execution.status === "running"
    )
      return {
        state: "waiting",
        title: "",
      };
    if (props.execution.status === "error")
      return {
        state: "error",
        title: message("runs.outputs.failed", {
          error: props.execution.errors.map((error) => error.message).join(" "),
        }),
      };
    if (!provenance().backendAvailable)
      return {
        state: "owner-unavailable",
        title: message("runs.outputs.backendDisconnected"),
      };
    if (
      props.app.backendFor(props.execution.ref.connection)?.protocol ===
        "dinkster" &&
      !props.execution.artifactsHydrated &&
      Object.keys(props.execution.outputs).length === 0
    )
      return {
        state: "loading",
        title: message("runs.outputs.loading"),
      };
    return {
      state: "empty",
      title: message("runs.outputs.empty"),
    };
  };
  // A saved video or sound opens in the viewer after the pictures; any other saved file opens in a new browser tab.
  const files = createMemo(() => executedFiles(props.execution));
  const viewerItems = createMemo(() => [
    ...images(),
    ...executedMediaItems(props.execution, (ref, digest) =>
      props.app.assetUrlForExecution(ref, digest),
    ),
  ]);
  return (
    <>
      <div
        class="outputs runs-output-thumbnails"
        data-chosen="true"
        aria-label={`${images().length} execution images`}
      >
        <For
          each={imageGroups()}
          fallback={
            <Show
              when={
                emptyState().state !== "waiting" &&
                emptyState().state !== "empty" &&
                emptyState().state !== "error"
              }
            >
              <span
                classList={{ "run-row-note": emptyState().state === "error" }}
                data-state={emptyState().state}
                role="status"
                data-tooltip-label={
                  emptyState().state === "error"
                    ? emptyState().title
                    : undefined
                }
                data-tooltip-visible-label
              >
                {emptyState().title}
              </span>
            </Show>
          }
        >
          {(group) => (
            <section class="output-iteration-group" aria-label={group.label}>
              <h3>{group.label}</h3>
              <div class="output-iteration-images" role="list">
                <For each={group.images}>
                  {({ image, index }) => (
                    <div role="listitem">
                      <ProductButton
                        type="button"
                        class="output-thumbnail"
                        aria-label={`Open ${executedImageLabel(image, index, images().length)}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setViewerIndex(index);
                        }}
                      >
                        <span class="output-thumbnail-preview">
                          <Show
                            when={!failed().has(image.key)}
                            fallback={<ProductImageUnavailable />}
                          >
                            <ViewerImage
                              image={image}
                              alt=""
                              checker
                              onError={() => markFailed(image.key)}
                            />
                          </Show>
                          <span class="output-thumbnail-position">
                            Output {index + 1} of {images().length}
                          </span>
                        </span>
                      </ProductButton>
                    </div>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
        <Show when={images().length > 4}>
          <ProductButton
            size="compact"
            aria-label={message("runs.outputs.all", { count: images().length })}
            onClick={(event) => {
              event.stopPropagation();
              setViewerIndex(4);
            }}
          >
            +{images().length - 4}
          </ProductButton>
        </Show>
        <For each={files()}>
          {(file) => (
            <ProductButton
              type="button"
              class="output-file-tile"
              data-kind={file.mediaType.split("/")[0]}
              aria-label={message("runs.chosen.openFile", {
                name: file.name || file.virtualPath,
              })}
              data-tooltip-label={file.name || file.virtualPath}
              onClick={(event) => {
                event.stopPropagation();
                const index = viewerItems().findIndex(
                  (item) =>
                    item.kind === "artifact" &&
                    item.digest === file.digest &&
                    isPlayableMedia(item.mediaType),
                );
                if (index >= 0) {
                  setViewerIndex(index);
                  return;
                }
                void openSavedFile(
                  props.app.assetUrlForExecution(
                    props.execution.ref,
                    file.digest,
                  ),
                  file.mediaType,
                );
              }}
            >
              <ProductIcon icon={fileIcon(file.mediaType)} />
              <span>{fileExtension(file)}</span>
            </ProductButton>
          )}
        </For>
      </div>
      {props.chosen}
      <Show when={viewerIndex() !== undefined}>
        <ExecutedImageViewer
          images={viewerItems()}
          initialIndex={viewerIndex()!}
          provenance={provenance()}
          tabs={props.app.pages}
          backendUrl={
            props.app.backendFor(props.execution.ref.connection)?.baseUrl
          }
          videoPlayback={props.app.videoPlayback}
          videoFacts={async (digest) => {
            const backend = props.app.backendFor(
              props.execution.ref.connection,
            );
            await backend?.fileFacts.ensure(digest);
            return backend?.fileFacts.read(digest);
          }}
          onRequestClose={() => setViewerIndex(undefined)}
        />
      </Show>
    </>
  );
}
