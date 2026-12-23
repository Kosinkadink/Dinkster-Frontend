import { createSignal as createSolidSignal, type Accessor, type Setter } from "solid-js"
import { engineMountSettingsRead } from "./engine-reads.js"
import { CanvasRenderer, canvasPaintTokens, defaultTokens, InteractionController, type LinkDropContext, layoutNode, withPreviewRegion, type NodeLayout, projectNodeLayoutWidth, type SceneNode, type TextMeasurer, type WidgetMeasure, type WidgetPainter } from "@dinkster/canvas"
import { defaultValuesOf, formatByteSize, asNodeId, type AssetRef, type CommandInvocation, type Diagnostic, type Json, type JsonObject, type NodeData } from "@dinkster/core"
import { currentGraphId, isFrozenTab, isReadOnlyTab, sharedReadOnlyReason, viewInstancePath, type AppState, type Tab } from "./app-state.js"
import { createAssetFieldImports } from "./asset-field-imports.js"
import { useAppMessage } from "./locale.js"
import { fileRowLiteralType } from "@dinkster/core"
import { type WidgetEditorState } from "./WidgetEditor.js"
import { widgetInputValueCommand } from "./widget-editor-command.js"
import { assetQuickListAllowed } from "./editors/AssetQuickList.js"
import { type EditorHostContext } from "./editors.js"
import { classifyDroppedFile, dropFolderLoader, dropLoader, dropLoaderInvocation, watchFileDropGraphOwner, type DropLoader } from "./file-drop.js"
import { ASSET_DRAG_TYPE, activeAssetDrag, readAssetDrag } from "./asset-browser/drag.js"
import { importAssetFile } from "./asset-browser/import-file.js"
import { appFailure, type AppFailure } from "./request-failure.js"
import { mediaAcceptsFile } from "./asset-browser/helpers.js"
import { desktopFileBridge, resolveDroppedAsset } from "./desktop-bridge.js"
import { activeProjectId } from "./projects.js"
import { placedSceneItemId, frameOwnerGuard, type WidgetLayoutRow } from "./canvas-host-helpers.js"
import { type PendingDropNode } from "./CanvasNodeOverlays.js"

/** The choice offered when a dropped picture or video carries a workflow. */
export type DropWorkflowChoice = {
  readonly signal: AbortSignal;
  readonly name: string;
  readonly video: boolean;
  readonly x: number;
  readonly y: number;
  readonly open: () => void;
  readonly use?: () => void;
  readonly dismiss: () => void;
};

/** What a file drop on the canvas reads from CanvasHost. */
export interface CanvasFileDropHost {
  readonly props: { readonly app: AppState; readonly host?: EditorHostContext };
  readonly message: ReturnType<typeof useAppMessage>;
  readonly modalPanel: Accessor<string>;
  readonly activeTab: () => Tab | undefined;
  readonly editor: Accessor<WidgetEditorState | undefined>;
  readonly paintedNodeFor: (nodeId: string) => SceneNode | undefined;
  readonly canvasEl: HTMLCanvasElement;
  readonly renderer: CanvasRenderer;
  readonly controller: InteractionController;
  readonly measure: TextMeasurer;
  readonly widgetMeasure: WidgetMeasure;
  readonly widgetPainter: Accessor<WidgetPainter>;
  readonly rowIsDriven: (nodeId: string, row: WidgetLayoutRow) => boolean;
  readonly dispatchInsertion: (
    tab: Tab,
    invocation: CommandInvocation,
    destination?: LinkDropContext["destination"],
    reportFailure?: (diagnostics: readonly Diagnostic[]) => void,
  ) => ReturnType<AppState["dispatchEditTo"]>;
  readonly assetFieldImports: ReturnType<typeof createAssetFieldImports>;
  readonly setPendingDropNodes: Setter<readonly PendingDropNode[]>;
  readonly setDropWorkflowChoice: Setter<DropWorkflowChoice | undefined>;
}

/**
 * Files dragged onto the canvas or pasted into it: each becomes a loader
 * node, a value for the field under the pointer, or an opened workflow.
 * CanvasHost registers the returned handlers on the canvas's parent.
 */
export function createCanvasFileDrop(host: CanvasFileDropHost) {
  const {
    props,
    message,
    modalPanel,
    activeTab,
    editor,
    paintedNodeFor,
    canvasEl,
    renderer,
    controller,
    measure,
    widgetMeasure,
    widgetPainter,
    rowIsDriven,
    dispatchInsertion,
    assetFieldImports,
    setPendingDropNodes,
    setDropWorkflowChoice,
  } = host;
  let fileDragDepth = 0;
  const acceptedFileTransfer = (
    transfer: DataTransfer | null,
  ): transfer is DataTransfer =>
    transfer !== null &&
    (transfer.types.includes(ASSET_DRAG_TYPE) ||
      transfer.types.includes("Files"));

  const externallyModalLocked = (): boolean =>
    modalPanel() !== "" ||
    document.querySelector('[aria-modal="true"]') !== null ||
    document.querySelector(".widget-editor[data-dismiss-blocked]") !== null;

  const fileDropDisabledReason = (): AppFailure | undefined => {
    if (externallyModalLocked()) return { key: "fileDrop.closeDialog", retryable: false };
    const tab = activeTab();
    if (tab === undefined) return { key: "fileDrop.noWorkflow", retryable: false };
    if (isFrozenTab(tab)) return { key: "fileDrop.returnToWorkflow", retryable: false };
    const shared = sharedReadOnlyReason(tab);
    return shared === undefined ? undefined : { key: shared, retryable: false };
  };

  const dropRefused = (name: string, reason: string | AppFailure): void => {
    props.app.showTransientStatus({ key: "fileDrop.notAdded", params: { name }, retryable: false }, {
      tone: "error",
      detail: reason,
      detailBelow: true,
    });
  };

  const tooLarge = (
    file: File,
    kind: string,
    tab: Tab,
  ): AppFailure | undefined => {
    if (desktopFileBridge()?.importFile) return undefined;
    const backend = props.app.backendForTab(tab);
    if (backend.protocol !== "dinkster") return undefined;
    const { maxBytes } = backend.connection.uploadAdmission(kind);
    return maxBytes === undefined || file.size <= maxBytes
      ? undefined
      : { key: "fileDrop.tooLarge", retryable: false, params: {
          size: formatByteSize(file.size),
          limit: formatByteSize(maxBytes),
        } };
  };

  const fileKind = (
    mediaType: string,
  ): "media/image" | "media/audio" | "media/video" | "data/latent" =>
    mediaType.startsWith("video/")
      ? "media/video"
      : mediaType.startsWith("audio/")
        ? "media/audio"
        : mediaType === "application/x-comfy-latent"
          ? "data/latent"
          : "media/image";

  const fileDropNodeAt = (event: DragEvent) => {
    const element =
      event.target instanceof Element ? event.target : undefined;
    const target = element?.closest("[data-editor-target]")
      ? editor()?.target
      : undefined;
    const ownerId =
      element?.closest<HTMLElement>("[data-node-id]")?.dataset["nodeId"] ??
      (target?.kind === "input" ? target.nodeId : undefined);
    if (ownerId !== undefined) return paintedNodeFor(ownerId);
    const rect = canvasEl.getBoundingClientRect();
    const world = renderer.toWorld(
      event.clientX - rect.left,
      event.clientY - rect.top,
    );
    return [...renderer.getScene().nodes]
      .reverse()
      .map((node) => paintedNodeFor(node.id) ?? node)
      .find(
        (item) =>
          item.frame === undefined &&
          world.x >= item.x &&
          world.x <= item.x + item.layout.width &&
          world.y >= item.y &&
          world.y <= item.y + item.layout.height,
      );
  };

  // DOM editors and players belong to their node even when another node
  // overlaps them. Canvas drops use the topmost painted node instead.
  const fileDropFieldAt = (
    event: DragEvent,
    mediaType: string,
    name: string,
  ) => {
    const tab = activeTab();
    if (tab === undefined || isReadOnlyTab(tab) || mediaType === "")
      return undefined;
    const node = fileDropNodeAt(event);
    if (
      node === undefined ||
      node.source !== undefined ||
      node.layout.minimized
    )
      return undefined;
    const rows = node.layout.rows.flatMap((row) => {
      if (
        row.kind !== "widget" ||
        row.readOnly ||
        row.disabled ||
        row.ghost === true ||
        row.spec === undefined ||
        !assetQuickListAllowed(
          row.spec,
          fileRowLiteralType(row),
          props.app.registryForTab(tab)?.mergeableTypes,
        ) ||
        rowIsDriven(node.id, row)
      )
        return [];
      const accept = row.spec.options["accept"];
      return Array.isArray(accept) &&
        mediaAcceptsFile(
          accept.filter((item): item is string => typeof item === "string"),
          mediaType,
          name,
        )
        ? [row]
        : [];
    });
    return rows.length === 1 ? { tab, node, row: rows[0]! } : undefined;
  };

  const draggedFileType = (transfer: DataTransfer): string => {
    if (transfer.types.includes(ASSET_DRAG_TYPE))
      return activeAssetDrag()?.asset.mediaType ?? "";
    const files = [...transfer.items].filter((item) => item.kind === "file");
    return files.length === 1 ? files[0]!.type : "";
  };

  const onFileDragEnter = (event: DragEvent): void => {
    if (!acceptedFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    fileDragDepth += 1;
  };

  const onFileDragOver = (event: DragEvent): void => {
    if (!acceptedFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const field = fileDropFieldAt(
      event,
      draggedFileType(event.dataTransfer),
      "",
    );
    controller.setFileDropTarget(
      field === undefined
        ? undefined
        : { nodeId: field.node.id, valueKey: field.row.valueKey },
    );
  };

  const onFileDragLeave = (event: DragEvent): void => {
    if (!acceptedFileTransfer(event.dataTransfer)) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0) controller.setFileDropTarget(undefined);
  };

  const activeFileDrops = new Set<() => void>();
  // One drop or paste: the guards that keep its files with the tab, graph
  // and project they were dropped on, and the Load nodes it is adding.
  const startCanvasFileDrop = (frame?: SceneNode) => {
    let tab = activeTab()!;
    const navigationGraphId = currentGraphId(tab);
    const graphId = frame?.frame?.graphId ?? navigationGraphId;
    const frameOwned = frameOwnerGuard(frame, renderer.getScene());
    const instancePath = viewInstancePath(tab);
    const backend = props.app.backendForTab(tab);
    const project = activeProjectId();
    const abort = new AbortController();
    let graphRetired = false;
    let settled = false;
    let stopGraphOwnerWatch: (() => void) | undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      activeFileDrops.delete(finish);
      abort.abort();
      stopWatches();
      stopGraphOwnerWatch?.();
      setPendingDropNodes((items) =>
        items.filter((item) => item.signal !== abort.signal),
      );
      setDropWorkflowChoice((choice) =>
        choice?.signal === abort.signal ? undefined : choice,
      );
    };
    const live = (): boolean => {
      const continuing = props.app.liveTabContinuing(tab.store);
      const current =
        !settled &&
        continuing !== undefined &&
        continuing.id ===
          (props.host?.tabId() ?? props.app.activeTabId.get()) &&
        activeProjectId() === project &&
        props.app.backendForTab(continuing) === backend &&
        !graphRetired &&
        currentGraphId(continuing) === navigationGraphId &&
        frameOwned(continuing.store.doc) &&
        !isReadOnlyTab(continuing) &&
        JSON.stringify(viewInstancePath(continuing)) ===
          JSON.stringify(instancePath) &&
        !externallyModalLocked();
      if (
        current &&
        (continuing !== tab || stopGraphOwnerWatch === undefined)
      ) {
        stopGraphOwnerWatch?.();
        tab = continuing;
        stopGraphOwnerWatch = watchFileDropGraphOwner({
          graphId,
          navigationGraphId,
          graphStillOwned: frameOwned,
          instancePath,
          instancePathSignal: tab.instancePath,
          document: tab.store.document,
          graphStack: tab.graphStack,
          cancel: finish,
          onRetired: () => {
            graphRetired = true;
          },
        });
      }
      if (!current) finish();
      return current;
    };
    const check = (): void => {
      live();
    };
    const watches = [
      props.app.activeTabId.subscribe(check),
      props.app.tabs.subscribe(check),
      props.app.tabTargets.subscribe(check),
      // Split layout changes can retarget this editor to another tab
      // without the app-global active tab moving.
      props.app.editorSplits.layout.subscribe(check),
    ];
    const stopWatches = (): void => {
      for (const stop of watches.splice(0)) stop();
    };
    activeFileDrops.add(finish);
    let running = 0;
    return {
      get tab() {
        return tab;
      },
      backend,
      graphId,
      navigationGraphId,
      frame,
      signal: abort.signal,
      live,
      finish,
      /** Ends the drop once its last node is added or refused. */
      hold: () => {
        running += 1;
      },
      release: () => {
        running -= 1;
        if (running === 0) finish();
      },
    };
  };
  type CanvasFileDrop = ReturnType<typeof startCanvasFileDrop>;

  // A loader that shows the file's picture shows "Adding" where the picture
  // will be, at the size the renderer gives that kind's preview. One that
  // names a folder shows it under its outputs, so removing it moves nothing.
  const pendingDropLayout = (
    loader: DropLoader,
    node: NodeData,
    mediaType: string,
    typeDisplayNames?: ReadonlyMap<string, string>,
  ) => {
    const base = layoutNode(
      loader.schema,
      node,
      { ...defaultTokens, typeDisplayNames },
      measure,
      widgetMeasure,
    );
    if (loader.input.widget?.place === true) {
      const height =
        defaultTokens.rowHeight * 2 +
        canvasPaintTokens.node.editorSpace.pad * 2;
      return {
        ...base,
        height: base.height + height,
        minHeight: base.minHeight + height,
        status: {
          x: defaultTokens.padX,
          y: base.height - defaultTokens.padBottom,
          width: base.width - defaultTokens.padX * 2,
          height,
        },
      };
    }
    const audio = mediaType.startsWith("audio/")
      ? canvasPaintTokens.node.audioPreview
      : undefined;
    const tokens =
      audio === undefined
        ? defaultTokens
        : {
            ...defaultTokens,
            previewMinHeight: audio.minHeight,
            previewDefaultHeight: audio.minHeight,
          };
    const widen = (layout: NodeLayout, minWidth: number): NodeLayout => ({
      ...projectNodeLayoutWidth(layout, Math.max(layout.width, minWidth)),
      minWidth: Math.max(layout.minWidth, minWidth),
    });
    let layout = withPreviewRegion(
      mediaType.startsWith("video/")
        ? widen(base, canvasPaintTokens.node.videoPreview.minWidth)
        : base,
      tokens,
    );
    if (audio !== undefined) layout = widen(layout, audio.minWidth);
    const picture = layout.preview!;
    return {
      ...layout,
      status: {
        x: picture.x,
        y: picture.y + tokens.previewCaptionHeight,
        width: picture.width,
        height: picture.height - tokens.previewCaptionHeight,
      },
    };
  };

  // The Load node is drawn where it will go, with the file named in its
  // field and "Adding" in place of its picture. The workflow changes once,
  // when the file is added; a refused file leaves no node and no undo step.
  const addLoadNode = async (
    drop: CanvasFileDrop,
    p: {
      readonly files: readonly File[];
      readonly mediaType: string;
      readonly loader: DropLoader;
      readonly position: { readonly x: number; readonly y: number };
      readonly placement?: LinkDropContext["destination"];
    },
  ): Promise<void> => {
    drop.hold();
    const own = new AbortController();
    const stop = (): void => own.abort();
    drop.signal.addEventListener("abort", stop);
    let unshow = (): void => {};
    try {
      const tab = drop.tab;
      const name = p.files[0]!.name;
      if (drop.backend.protocol !== "dinkster") {
        dropRefused(name, { key: "fileDrop.needsEngine", retryable: false });
        return;
      }
      const connection = drop.backend.connection;
      const kind = fileKind(p.mediaType);
      const valueKey = p.loader.input.id;
      let folder:
        | { readonly mount: string; readonly name: string }
        | undefined;
      if (p.loader.input.widget?.place === true) {
        const mount = (await engineMountSettingsRead(connection)())
          .importMount;
        if (!drop.live()) return;
        if (mount === undefined) {
          dropRefused(name, { key: "fileDrop.noImportFolder", retryable: false });
          return;
        }
        const now = new Date();
        const two = (value: number) => String(value).padStart(2, "0");
        folder = {
          mount,
          name: `dropped-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`,
        };
      }
      const shown: Json =
        folder !== undefined
          ? `mounts/${folder.mount}/${folder.name}`
          : {
              digest: `blake3:${"0".repeat(64)}`,
              name,
              size: p.files[0]!.size,
              mediaType: p.mediaType,
              virtualPath: "",
            };
      const node: NodeData = {
        id: asNodeId("__file_drop__"),
        type: p.loader.schema.type,
        title: p.loader.schema.displayName,
        values: {
          ...(defaultValuesOf(p.loader.schema) as Record<string, Json>),
          [valueKey]: shown,
        },
      };
      const layout = pendingDropLayout(
        p.loader,
        node,
        p.mediaType,
        props.app.registryForTab(tab)?.typeDisplayNames,
      );
      const total = p.files.reduce((sum, file) => sum + file.size, 0);
      const received = p.files.map(() => 0);
      const [progress, setProgress] = createSolidSignal<number | undefined>(
        0,
      );
      const pending: PendingDropNode = {
        tab,
        graphId: drop.navigationGraphId,
        signal: drop.signal,
        name,
        x: p.position.x,
        y: p.position.y,
        width: layout.width,
        height: layout.height,
        status: layout.status,
        progress,
        stop,
        paint: (canvas, scale) => {
          canvas.style.width = `${layout.width * scale}px`;
          canvas.style.height = `${layout.height * scale}px`;
          const painter = new CanvasRenderer(
            canvas,
            renderer.getDesignTokens(),
            widgetPainter(),
          );
          try {
            painter.setGridVisible(false);
            painter.setScene({
              graphId: "__file_drop__",
              nodes: [
                { id: node.id, x: 0, y: 0, node, layout, isSubgraph: false },
              ],
              links: [],
              reroutes: [],
              netStubs: [],
              groups: [],
              boundaryNodes: [],
              diagnostics: [],
            });
            painter.setViewport({ x: 0, y: 0, scale });
            painter.renderNow();
          } finally {
            painter.dispose();
          }
        },
      };
      setPendingDropNodes((items) => [...items, pending]);
      unshow = () =>
        setPendingDropNodes((items) =>
          items.filter((item) => item !== pending),
        );
      const acceptValue = p.loader.input.widget?.options["accept"];
      const accept = Array.isArray(acceptValue)
        ? acceptValue.filter(
            (item): item is string => typeof item === "string",
          )
        : [];
      const assets: AssetRef[] = [];
      for (const [index, file] of p.files.entries()) {
        const body =
          file.type === p.mediaType || desktopFileBridge()?.importFile
            ? file
            : new File([file], file.name, { type: p.mediaType });
        const result = await importAssetFile(body, {
          baseUrl: drop.backend.baseUrl,
          connection,
          accept,
          kind,
          destination:
            folder === undefined
              ? {}
              : { mount: folder.mount, folder: folder.name },
          current: () => !own.signal.aborted && drop.live(),
          signal: own.signal,
          onProgress: (value) => {
            received[index] =
              value.phase === "copying" && value.total !== null
                ? value.received
                : file.size;
            setProgress(
              total > 0
                ? Math.min(
                    1,
                    received.reduce((sum, item) => sum + item, 0) / total,
                  )
                : undefined,
            );
          },
        });
        if (result === undefined || own.signal.aborted || !drop.live())
          return;
        if (drop.backend.fileFacts.failure(result.asset.digest)?.retryable)
          void drop.backend.fileFacts.retry(result.asset.digest);
        assets.push(result.asset as AssetRef);
      }
      const value: Json =
        folder !== undefined
          ? assets[0]!.virtualPath.split("/").slice(0, -1).join("/")
          : (assets[0]! as unknown as Json);
      const local = {
        x: p.position.x - (drop.frame?.frame?.offsetX ?? 0),
        y: p.position.y - (drop.frame?.frame?.offsetY ?? 0),
      };
      const nodeId = drop.tab.store.predictedNodeId(drop.graphId);
      const outcome = await dispatchInsertion(
        drop.tab,
        dropLoaderInvocation(drop.graphId, local, p.loader, value),
        p.placement,
        () => {},
      );
      if (!outcome.ok) {
        dropRefused(
          name,
          { key: "fileDrop.insertFailed", retryable: false,
            detail: outcome.diagnostics.map((item) => item.message).join(" ") },
        );
        return;
      }
      if (nodeId !== undefined && activeTab() === drop.tab)
        controller.setSelection([
          placedSceneItemId(drop.frame, nodeId, renderer.getScene()),
        ]);
    } catch (error) {
      if (!own.signal.aborted && drop.live())
        dropRefused(
          p.files[0]!.name,
          appFailure(error, "fileDrop.readFailed"),
        );
    } finally {
      drop.signal.removeEventListener("abort", stop);
      unshow();
      drop.release();
    }
  };

  // A dropped workflow opens as it always has; a latent holding one opens
  // that workflow, or becomes Load Latent when it cannot open.
  const openDroppedWorkflow = async (
    drop: CanvasFileDrop,
    document: unknown,
    name: string,
    prompt?: JsonObject,
    origin: "open" | "drop" = "drop",
  ): Promise<boolean> => {
    drop.hold();
    try {
      return await props.app.importWorkflowFile(
        { name, text: async () => JSON.stringify(document) },
        drop.live,
        prompt,
        origin,
      );
    } finally {
      drop.release();
    }
  };

  // Shared ingress for local files entering the canvas, whether dropped or
  // pasted: the same guards, the same nodes, the same refusals.
  const ingestCanvasFiles = (
    files: readonly File[],
    position: { x: number; y: number },
    pointer: { x: number; y: number } | undefined,
    frame?: SceneNode,
    placement?: LinkDropContext["destination"],
  ): void => {
    const origin = pointer === undefined ? "open" : "drop";
    const disabled = fileDropDisabledReason();
    if (disabled !== undefined) {
      dropRefused(files[0]!.name, disabled);
      return;
    }
    const drop = startCanvasFileDrop(frame);
    drop.hold();
    void (async () => {
      const classified: {
        readonly file: File;
        readonly mediaType: string;
        readonly embedded?: {
          readonly workflow: unknown;
          readonly prompt?: JsonObject;
        };
      }[] = [];
      for (const file of files) {
        let existing: AssetRef | undefined;
        if (drop.backend.protocol === "dinkster") {
          try {
            existing = await resolveDroppedAsset(
              drop.backend.baseUrl,
              file,
              drop.live,
            );
          } catch (error) {
            if (drop.live()) dropRefused(file.name,
              appFailure(error, "fileDrop.readFailed"));
            continue;
          }
        }
        if (!drop.live()) return;
        if (existing !== undefined) {
          classified.push({ file, mediaType: existing.mediaType });
          continue;
        }
        const classification = await classifyDroppedFile(file);
        if (!drop.live()) return;
        if (classification.kind === "rejected")
          dropRefused(
            file.name,
            classification.code === "fileDrop.unsupported"
              ? { key: "fileDrop.noLoader", retryable: false }
              : classification.failure,
          );
        else if (classification.kind === "workflow") {
          if (files.length === 1)
            await openDroppedWorkflow(
              drop,
              classification.document,
              file.name,
              undefined,
              origin,
            );
          else dropRefused(file.name, { key: "fileDrop.workflowAlone", retryable: false });
        } else if (classification.kind === "latent") {
          if (
            classification.metadata.workflow !== undefined &&
            (await openDroppedWorkflow(
              drop,
              classification.metadata.workflow,
              "dropped-latent-workflow.json",
              undefined,
              origin,
            ))
          )
            continue;
          if (!drop.live()) return;
          classified.push({ file, mediaType: "application/x-comfy-latent" });
        } else
          classified.push({
            file,
            mediaType: classification.mediaType,
            ...("embeddedWorkflow" in classification &&
            classification.embeddedWorkflow !== undefined
              ? {
                  embedded: {
                    workflow: classification.embeddedWorkflow,
                    ...(classification.embeddedPrompt === undefined
                      ? {}
                      : { prompt: classification.embeddedPrompt }),
                  },
                }
              : {}),
          });
      }
      const schemas = [
        ...(props.app.registryForTab(drop.tab)?.schemas.values() ?? []),
      ];
      const loaderFor = (
        item: (typeof classified)[number],
      ): DropLoader | undefined => {
        const loader = dropLoader(schemas, item.mediaType, item.file.name);
        if (loader === undefined)
          dropRefused(item.file.name, { key: "fileDrop.noLoader", retryable: false });
        return loader;
      };
      const admitted = classified.filter((item) => {
        const problem = tooLarge(
          item.file,
          fileKind(item.mediaType),
          drop.tab,
        );
        if (problem !== undefined) dropRefused(item.file.name, problem);
        return problem === undefined;
      });
      // A picture or video that holds its workflow asks which one is meant.
      const only =
        admitted.length === 1 && files.length === 1
          ? admitted[0]!
          : undefined;
      if (only?.embedded !== undefined) {
        const loader = loaderFor(only);
        drop.hold();
        setDropWorkflowChoice({
          signal: drop.signal,
          name: only.file.name,
          video: only.mediaType.startsWith("video/"),
          x:
            pointer?.x ??
            canvasEl.getBoundingClientRect().left + canvasEl.clientWidth / 2,
          y:
            pointer?.y ??
            canvasEl.getBoundingClientRect().top + canvasEl.clientHeight / 2,
          open: () => {
            setDropWorkflowChoice(undefined);
            void openDroppedWorkflow(
              drop,
              only.embedded!.workflow,
              only.file.name,
              only.embedded!.prompt,
              only.mediaType.startsWith("video/") ? "open" : origin,
            ).finally(drop.release);
          },
          ...(loader === undefined
            ? {}
            : {
                use: () => {
                  setDropWorkflowChoice(undefined);
                  void addLoadNode(drop, {
                    files: [only.file],
                    mediaType: only.mediaType,
                    loader,
                    position,
                    ...(placement === undefined ? {} : { placement }),
                  }).finally(drop.release);
                },
              }),
          dismiss: () => {
            setDropWorkflowChoice(undefined);
            drop.release();
          },
        });
        return;
      }
      // Several pictures become one node reading them as a folder; every
      // other file becomes its own node, set out in a column.
      const pictures = admitted.filter((item) =>
        item.mediaType.startsWith("image/"),
      );
      const folderLoader =
        pictures.length > 1
          ? dropFolderLoader(schemas, pictures[0]!.mediaType)
          : undefined;
      const groups = [
        ...(folderLoader !== undefined
          ? [
              {
                files: pictures.map((item) => item.file),
                mediaType: pictures[0]!.mediaType,
                loader: folderLoader,
              },
            ]
          : []),
        ...admitted
          .filter(
            (item) =>
              folderLoader === undefined ||
              !item.mediaType.startsWith("image/"),
          )
          .flatMap((item) => {
            const loader = loaderFor(item);
            return loader === undefined
              ? []
              : [{ files: [item.file], mediaType: item.mediaType, loader }];
          }),
      ];
      let y = position.y;
      for (const group of groups) {
        void addLoadNode(drop, {
          ...group,
          position: { x: position.x, y },
          ...(placement === undefined ? {} : { placement }),
        });
        // The next node goes under this one as it is drawn while adding.
        y +=
          pendingDropLayout(
            group.loader,
            {
              id: asNodeId("__file_drop__"),
              type: group.loader.schema.type,
              values: defaultValuesOf(group.loader.schema) as Record<
                string,
                Json
              >,
            },
            group.mediaType,
          ).height + defaultTokens.rowHeight;
      }
    })()
      .catch(() => {
        if (drop.live())
          dropRefused(files[0]!.name, { key: "fileDrop.readFailed", retryable: true });
      })
      .finally(drop.release);
  };

  const onFileDrop = (event: DragEvent): void => {
    const transfer = event.dataTransfer;
    if (!acceptedFileTransfer(transfer)) return;
    event.preventDefault();
    event.stopPropagation();
    fileDragDepth = 0;
    controller.setFileDropTarget(undefined);
    if (transfer.types.includes(ASSET_DRAG_TYPE)) {
      try {
        const data = readAssetDrag(transfer.getData(ASSET_DRAG_TYPE));
        const disabled = fileDropDisabledReason();
        if (disabled !== undefined) {
          dropRefused(data.asset.name, disabled);
          return;
        }
        const tab = activeTab()!;
        const backend = props.app.backendForTab(tab);
        if (
          data.project !== activeProjectId() ||
          data.baseUrl !== backend.baseUrl
        ) {
          dropRefused(
            data.asset.name,
            { key: "fileDrop.wrongOwner", retryable: false },
          );
          return;
        }
        const asset = data.asset as unknown as Json;
        if (backend.fileFacts.failure(data.asset.digest)?.retryable)
          void backend.fileFacts.retry(data.asset.digest);
        const field = fileDropFieldAt(
          event,
          data.asset.mediaType,
          data.asset.name,
        );
        if (field !== undefined) {
          const row = field.row;
          void props.app.dispatchEditTo(
            tab,
            widgetInputValueCommand(
              currentGraphId(tab),
              {
                kind: "input",
                nodeId: field.node.id,
                valueKey: row.valueKey,
                ...(row.familyOwner !== undefined
                  ? { familyOwner: row.familyOwner }
                  : {}),
                ...(row.materialize !== undefined
                  ? { materialize: row.materialize }
                  : {}),
                ...(row.selector !== undefined
                  ? { selector: row.selector }
                  : {}),
              },
              asset,
            ),
          );
          return;
        }
        if (fileDropNodeAt(event) !== undefined) return;
        const loader = dropLoader(
          [...(props.app.registryForTab(tab)?.schemas.values() ?? [])],
          data.asset.mediaType,
          data.asset.name,
        );
        if (!loader) {
          dropRefused(data.asset.name, { key: "fileDrop.noLoader", retryable: false });
          return;
        }
        const rect = canvasEl.getBoundingClientRect();
        const world = renderer.toWorld(
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
        void dispatchInsertion(
          tab,
          dropLoaderInvocation(
            currentGraphId(tab),
            { x: Math.round(world.x), y: Math.round(world.y) },
            loader,
            asset,
          ),
        );
      } catch (error) {
        dropRefused(message("fileDrop.asset"), appFailure(error, "fileDrop.readFailed"));
      }
      return;
    }
    const files = [...transfer.files];
    if (files.length === 0) return;
    // A file dropped onto a node's matching field fills that field; the
    // field changes only once the file is added, so a refusal loses nothing.
    const field =
      files.length === 1
        ? fileDropFieldAt(event, files[0]!.type, files[0]!.name)
        : undefined;
    if (field !== undefined && fileDropDisabledReason() === undefined) {
      const problem = tooLarge(
        files[0]!,
        fileKind(files[0]!.type),
        field.tab,
      );
      if (problem !== undefined) {
        dropRefused(files[0]!.name, problem);
        return;
      }
      const row = field.row;
      void assetFieldImports.start(
        {
          tab: field.tab,
          graphId: currentGraphId(field.tab),
          label: row.name ?? row.label,
          target: {
            kind: "input",
            nodeId: field.node.id,
            valueKey: row.valueKey,
            ...(row.familyOwner !== undefined
              ? { familyOwner: row.familyOwner }
              : {}),
            ...(row.materialize !== undefined
              ? { materialize: row.materialize }
              : {}),
            ...(row.selector !== undefined ? { selector: row.selector } : {}),
          },
          spec: row.spec,
          viewId: row.viewId,
          ...(row.filePicker === true ? { filePicker: true } : {}),
          declaredType: fileRowLiteralType(row),
          ...(row.sourceFilename !== undefined
            ? { sourceFilename: row.sourceFilename }
            : {}),
          ...(props.app.registryForTab(field.tab)?.mergeableTypes !==
          undefined
            ? {
                mergeableTypes: props.app.registryForTab(field.tab)!
                  .mergeableTypes!,
              }
            : {}),
          multiline: false,
          rect: {
            x: field.node.x,
            y: field.node.y + row.y,
            width: field.node.layout.width,
            height: row.height,
          },
          initial: field.node.node.values[row.valueKey] ?? null,
        },
        files[0]!,
        { remember: false },
        (reason) => dropRefused(files[0]!.name, reason),
      );
      return;
    }
    if (fileDropNodeAt(event) !== undefined) return;
    const rect = canvasEl.getBoundingClientRect();
    const world = renderer.toWorld(
      event.clientX - rect.left,
      event.clientY - rect.top,
    );
    ingestCanvasFiles(
      files,
      { x: Math.round(world.x), y: Math.round(world.y) },
      { x: event.clientX, y: event.clientY },
    );
  };
  return {
    onFileDragEnter,
    onFileDragOver,
    onFileDragLeave,
    onFileDrop,
    ingestCanvasFiles,
    activeFileDrops,
  };
}
