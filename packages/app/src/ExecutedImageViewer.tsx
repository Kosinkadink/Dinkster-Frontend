import {
  batch,
  createEffect,
  createMemo,
  createSignal as createSolidSignal,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import {
  fetchRequest,
  type ConnectionStatus,
  type ExecutionState,
  type SchemaRegistry,
} from "@dinkster/client";
import { documentIdentityOf, documentResolver } from "@dinkster/core";
import AudioLines from "lucide-solid/icons/audio-lines";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Columns2 from "lucide-solid/icons/columns-2";
import Download from "lucide-solid/icons/download";
import Film from "lucide-solid/icons/film";
import FolderOpen from "lucide-solid/icons/folder-open";
import GitCompare from "lucide-solid/icons/git-compare";
import ImageIcon from "lucide-solid/icons/image";
import Info from "lucide-solid/icons/info";
import PanelTop from "lucide-solid/icons/panel-top";
import SquareSplitHorizontal from "lucide-solid/icons/square-split-horizontal";
import X from "lucide-solid/icons/x";
import type { LucideIcon } from "lucide-solid";
import type { NodePreview } from "@dinkster/canvas";
import { resolveNodeOccurrence } from "./problem-display.js";
import { ProductModalSurface as ModalSurface } from "@dinkster/ui";
import {
  executedImageLabel,
  isPlayableMedia,
  type ExecutedImage,
  type ExecutedImageBatch,
} from "./executed-image-inventory.js";
import { VideoPreview } from "./VideoPreview.js";
import { AudioTransport } from "./AudioTransport.js";
import {
  VideoPlaybackMemory,
  fileVideoInspection,
  type VideoInspection,
  type VideoNodePreview,
} from "./video-preview.js";
import { useAppMessage } from "./locale.js";
import { ProductButton } from "./ProductControls.js";
import { ProductNotice } from "./ProductForm.js";
import { PreviewDownload } from "./PreviewDownload.js";
import { assetPlaceLabel } from "./asset-browser/control-bar.js";
import {
  ProductButton as SharedProductButton,
  ProductCopyButton,
  ProductIcon,
  ProductIconButton,
  ProductImage,
  ProductImageUnavailable,
  ProductMenu,
  ProductScrollbar,
} from "@dinkster/ui";
import { desktopFileBridge } from "./desktop-bridge.js";
import { activeProjectId, scopedStorageKey } from "./projects.js";
import { failureMessage } from "./request-failure.js";
import type { PageTabDescriptor } from "./page-tabs.js";
import type { WorkflowTabItem } from "./WorkflowTabs.js";

export interface ExecutionOutputProvenance {
  readonly backendId: string;
  readonly backendLabel: string;
  readonly backendAvailable: boolean;
  readonly showBackend: boolean;
  /** Undefined or empty when the run does not say; Details then leaves the fact out. */
  readonly workflowName: string | undefined;
  /** The title of the node that made a result, when the run's document can name it. */
  nodeTitle(runtimeId: string): string | undefined;
}

export function executionOutputProvenance(
  execution: Pick<ExecutionState, "ref" | "workflowName" | "artifact">,
  backend:
    | {
        readonly label: string;
        readonly connection: { readonly status: { get(): ConnectionStatus } };
        readonly registry?: { get(): SchemaRegistry | undefined };
      }
    | undefined,
  showBackend = false,
): ExecutionOutputProvenance {
  const artifact = execution.artifact;
  const snapshot = artifact?.snapshot;
  return {
    backendId: String(execution.ref.connection),
    backendLabel: backend?.label ?? "Removed machine",
    backendAvailable: backend?.connection.status.get() === "connected",
    showBackend,
    workflowName:
      execution.workflowName ??
      (snapshot && snapshot.graphs[snapshot.root]?.name),
    nodeTitle(runtimeId) {
      const identity = documentIdentityOf(
        runtimeId,
        artifact?.provenance.toSource,
      );
      const occurrence =
        snapshot && identity
          ? resolveNodeOccurrence(snapshot, identity.occurrence)
          : undefined;
      const node =
        snapshot && occurrence
          ? snapshot.graphs[occurrence.graphId]?.nodes[occurrence.nodeId]
          : undefined;
      const registry = backend?.registry?.get();
      return (
        node?.title ||
        (node && snapshot && registry
          ? documentResolver(snapshot, registry.resolve)(node.type)?.displayName
          : undefined) ||
        undefined
      );
    },
  };
}

/** What a result without a file name or a known node is called. */
const UNNAMED_OUTPUT = "Output";

/** The engine's facts for a saved file, by digest: size, frame count, frame rate and length. */
export type ViewerVideoFacts = (
  digest: string,
) => Promise<
  | Partial<Record<"width" | "height" | "frames" | "fps" | "duration", number>>
  | undefined
>;

const clamp = (value: number, count: number): number =>
  Math.max(0, Math.min(Math.trunc(value), Math.max(0, count - 1)));

/** Each mounted tile owns its request and URL; unmounting cancels and releases both. */
export function ViewerImage(props: {
  readonly image: ExecutedImage;
  readonly alt: string;
  readonly fit?: boolean;
  /** Draws the transparency checker behind the picture. */
  readonly checker?: boolean;
  /** The picture's size and position, where the viewer places it. */
  readonly placement?:
    | {
        readonly width: string;
        readonly height: string;
        readonly left: string;
        readonly top: string;
      }
    | undefined;
  readonly onLoad?: (element: HTMLImageElement) => void;
  readonly onError: (message?: string) => void;
}) {
  const [url, setUrl] = createSolidSignal(
    props.image.load === undefined ? props.image.url : "",
  );
  const [color, setColor] = createSolidSignal<string>();
  const [ready, setReady] = createSolidSignal(false);
  createEffect(() => {
    const image = props.image;
    // A fresh copy of the same item keeps its loaded picture: the img stays and fires no second load.
    if (image.load === undefined) {
      if (image.url !== untrack(url)) {
        setReady(false);
        setUrl(image.url);
      }
      return;
    }
    setReady(false);
    const controller = new AbortController();
    let ownedUrl: string | undefined;
    setUrl("");
    setColor(undefined);
    const load = async () => {
      if (controller.signal.aborted) return;
      const result =
        image.load === undefined
          ? await fetchRequest(image.url, { signal: controller.signal }).then(
              async (response) => {
                if (!response.ok)
                  throw new Error(`Image unavailable: ${response.status}`);
                return {
                  available: true as const,
                  bytes: await response.arrayBuffer(),
                  mime: response.headers.get("content-type") ?? image.mediaType,
                };
              },
            )
          : await image.load(controller.signal);
      if (controller.signal.aborted) return;
      if (!result.available) {
        props.onError(`${result.reason}: ${result.error}`);
        return;
      }
      if (
        !result.mime.startsWith("image/") ||
        result.bytes.byteLength > 64 * 1024 * 1024
      ) {
        props.onError(
          "Image rendition exceeds the preview budget or is not an image.",
        );
        return;
      }
      ownedUrl = URL.createObjectURL(
        new Blob([result.bytes], { type: result.mime }),
      );
      setColor("colorTransform" in result ? result.colorTransform : undefined);
      setUrl(ownedUrl);
    };
    void load().catch((error: unknown) => {
      if (!controller.signal.aborted)
        props.onError(failureMessage(error, "Image unavailable."));
    });
    onCleanup(() => {
      controller.abort();
      if (ownedUrl !== undefined) URL.revokeObjectURL(ownedUrl);
    });
  });
  return (
    <>
      <Show when={!ready()}>
        <span class="output-image-pending" aria-hidden="true" />
      </Show>
      <Show when={url()}>
        <ProductImage
          place="viewer"
          src={url()}
          alt={props.alt}
          fit={props.fit}
          checker={props.checker}
          placement={props.placement}
          loading="eager"
          draggable
          fallback={<></>}
          onLoad={(event) => {
            setReady(true);
            props.onLoad?.(event.currentTarget);
          }}
          onError={() => props.onError()}
        />
      </Show>
      <Show when={color()}>
        {(label) => (
          <span class="output-preview-color">
            Preview color: {label()} (display only)
          </span>
        )}
      </Show>
    </>
  );
}

/**
 * A video or a sound in the viewer, with the player a node preview uses. An
 * item a node already plays is played as it is; otherwise its bytes are read
 * and typed by the recorded media type, since the engine serves them untyped.
 */
function ViewerMedia(props: {
  readonly item: ExecutedImage;
  readonly videoPlayback: VideoPlaybackMemory;
  readonly initialIndex?: number | undefined;
  readonly onDimensions: (dimensions: {
    width: number;
    height: number;
  }) => void;
  readonly onDuration: (seconds: number) => void;
  readonly onFrameRate: (fps: number) => void;
  readonly onError: (message?: string) => void;
  readonly onDownload: (download: NodePreview["download"]) => void;
  readonly onInspectionChange: (
    inspection: VideoInspection | undefined,
  ) => void;
  readonly videoFacts?: ViewerVideoFacts | undefined;
}) {
  const kind = () =>
    props.item.mediaType.startsWith("video/")
      ? ("video" as const)
      : ("audio" as const);
  const [media, setMedia] = createSolidSignal<NodePreview>();
  createEffect(() => {
    const item = props.item;
    if (item.media !== undefined) {
      const fps = (item.media as VideoNodePreview).videoInspection?.fps;
      if (fps !== undefined) props.onFrameRate(fps);
      setMedia(item.media);
      return;
    }
    setMedia(undefined);
    const controller = new AbortController();
    let ownedUrl: string | undefined;
    // Facts describe the file; frame pictures carry its exact decoded positions.
    const facts =
      kind() === "video" &&
      item.digest !== undefined &&
      props.videoFacts !== undefined
        ? props.videoFacts(item.digest).catch(() => undefined)
        : Promise.resolve(undefined);
    void fetchRequest(item.url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`Media unavailable: ${response.status}`);
        const blob = new Blob([await response.arrayBuffer()], {
          type: item.mediaType,
        });
        const known = await facts;
        const videoInspection = fileVideoInspection(
          known,
          kind() === "video" && item.digest !== undefined
            ? { url: `${item.url}/video` }
            : undefined,
        );
        if (controller.signal.aborted) return;
        if (known?.fps !== undefined) props.onFrameRate(known.fps);
        ownedUrl = URL.createObjectURL(blob);
        setMedia({
          kind: kind(),
          mime: item.mediaType,
          src: ownedUrl,
          ...(videoInspection === undefined ? {} : { videoInspection }),
        } as VideoNodePreview);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          props.onError(failureMessage(error, "Media unavailable."));
      });
    onCleanup(() => {
      controller.abort();
      if (ownedUrl !== undefined) URL.revokeObjectURL(ownedUrl);
    });
  });
  return (
    <Show
      when={media()}
      keyed
      fallback={<span class="output-image-pending" aria-hidden="true" />}
    >
      {(current) => (
        <Show
          when={kind() === "video"}
          fallback={
            <AudioTransport
              media={current}
              interactive
              decodeWaveform={current.audio === undefined}
              onDuration={props.onDuration}
            />
          }
        >
          <VideoPreview
            media={current}
            playback={props.videoPlayback.for(props.item.key)}
            initialIndex={props.initialIndex}
            autoplay={false}
            onDimensions={props.onDimensions}
            onDuration={props.onDuration}
            onDownload={props.onDownload}
            onInspectionChange={props.onInspectionChange}
          />
        </Show>
      )}
    </Show>
  );
}

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** Fitted to the window, or a scale of the picture's own pixels. */
type Zoom = "fit" | number;
const ZOOM_STEPS = [0.25, 0.5, 1, 2, 4] as const;
/** Strip tile pitch: a 64px tile and an 8px gap, as `.viewer-strip-tile` draws them. */
const TILE = 72;
type Kind = "picture" | "video" | "sound";
const kindOf = (mediaType: string): Kind =>
  mediaType.startsWith("video/")
    ? "video"
    : mediaType.startsWith("audio/")
      ? "sound"
      : "picture";
const kindIcon = (kind: Kind): LucideIcon =>
  kind === "video" ? Film : kind === "sound" ? AudioLines : ImageIcon;
const originalVideoDownload = (
  image: ExecutedImage,
  inspection = (image.media as VideoNodePreview | undefined)?.videoInspection,
): NodePreview["download"] =>
  inspection?.download !== undefined
    ? inspection.download(inspection.index)
    : image.media?.download?.previewOnly === true
      ? undefined
      : image.media?.download;
const format = (
  image: ExecutedImage,
  inspection = (image.media as VideoNodePreview | undefined)?.videoInspection,
): string => {
  if (!image.mediaType.startsWith("video/"))
    return image.mediaType.split("/").at(-1)?.toUpperCase() ?? "";
  const original = originalVideoDownload(image, inspection);
  const container =
    image.media === undefined
      ? image.mediaType
      : original !== undefined
        ? original.mediaType
        : inspection?.container;
  switch (container?.toLowerCase()) {
    case "mkv":
    case "matroska":
    case "video/x-matroska":
      return "MKV";
    case "mp4":
    case "video/mp4":
      return "MP4";
    case "webm":
    case "video/webm":
      return "WebM";
    case "mov":
    case "video/quicktime":
      return "MOV";
    default:
      return "";
  }
};

/** What a viewer shows: the results it was opened with and where they came from. */
export interface ViewerResults {
  readonly images: readonly ExecutedImage[];
  readonly videoPlayback?: VideoPlaybackMemory | undefined;
  readonly batch?: ExecutedImageBatch | undefined;
  readonly provenance: ExecutionOutputProvenance;
  readonly backendUrl?: string | undefined;
  readonly videoFacts?: ViewerVideoFacts | undefined;
}

/** The app's page tabs, where Open as tab puts a viewer. */
export interface ViewerTabHost {
  register(page: PageTabDescriptor<never>): () => void;
  open(pageId: string, parameters?: unknown, activate?: boolean): unknown;
  descriptor(pageId: string): unknown;
  readonly changed: {
    subscribe(listener: (tabs: readonly WorkflowTabItem[]) => void): () => void;
  };
}

export const isViewerTab = (tab: WorkflowTabItem): boolean =>
  tab.id.startsWith("page:viewer:");

/** Saved results keep only what a reopened tab needs to read the files again. */
type SavedResult = Pick<
  ExecutedImage,
  | "key"
  | "runtimeId"
  | "outputId"
  | "descriptorIndex"
  | "url"
  | "kind"
  | "mediaType"
  | "name"
  | "digest"
  | "virtualPath"
>;

interface SavedViewerTab {
  readonly pageId: string;
  readonly index: number;
  readonly results: readonly SavedResult[];
  readonly backendUrl?: string;
  readonly backendId: string;
  readonly backendLabel: string;
  readonly showBackend: boolean;
  readonly workflowName?: string;
  readonly titles: Readonly<Record<string, string>>;
}

/** Larger result sets keep their tab for the session only. */
const SAVED_RESULTS_LIMIT = 500;
const viewerTabsKey = (): string => scopedStorageKey("dinkster.viewerTabs");

function readSavedViewerTabs(): SavedViewerTab[] {
  try {
    const value: unknown = JSON.parse(
      globalThis.localStorage?.getItem(viewerTabsKey()) ?? "[]",
    );
    return Array.isArray(value)
      ? value.filter(
          (entry): entry is SavedViewerTab =>
            typeof entry?.pageId === "string" && Array.isArray(entry.results),
        )
      : [];
  } catch {
    return [];
  }
}

function writeSavedViewerTabs(
  update: (tabs: SavedViewerTab[]) => SavedViewerTab[],
): void {
  try {
    globalThis.localStorage?.setItem(
      viewerTabsKey(),
      JSON.stringify(update(readSavedViewerTabs())),
    );
  } catch {
    // Without browser storage the tab still works; it ends with the session.
  }
}

/**
 * Only files the engine keeps are saved: a picture held in memory by the run
 * that made it cannot be read again after a reload.
 */
function savedViewerTab(
  pageId: string,
  results: ViewerResults,
  index: number,
): SavedViewerTab | undefined {
  const count = results.batch?.count ?? results.images.length;
  if (count > SAVED_RESULTS_LIMIT) return undefined;
  const kept: SavedResult[] = [];
  let shownAt: number | undefined;
  for (let at = 0; at < count; at++) {
    const image = results.batch?.imageAt(at) ?? results.images[at];
    if (image === undefined || image.load !== undefined || image.url === "")
      continue;
    if (at === index) shownAt = kept.length;
    const {
      key,
      runtimeId,
      outputId,
      descriptorIndex,
      url,
      kind,
      mediaType,
      name,
      digest,
      virtualPath,
    } = image;
    kept.push({
      key,
      runtimeId,
      outputId,
      descriptorIndex,
      url,
      kind,
      mediaType,
      ...(name === undefined ? {} : { name }),
      ...(digest === undefined ? {} : { digest }),
      ...(virtualPath === undefined ? {} : { virtualPath }),
    });
  }
  if (shownAt === undefined) return undefined;
  const { provenance } = results;
  return {
    pageId,
    index: shownAt,
    results: kept,
    backendId: provenance.backendId,
    backendLabel: provenance.backendLabel,
    showBackend: provenance.showBackend,
    ...(provenance.workflowName
      ? { workflowName: provenance.workflowName }
      : {}),
    titles: Object.fromEntries(
      kept.flatMap((image) => {
        const title = provenance.nodeTitle(image.runtimeId);
        return title === undefined ? [] : [[image.runtimeId, title]];
      }),
    ),
    ...(results.backendUrl === undefined
      ? {}
      : { backendUrl: results.backendUrl }),
  };
}

function registerViewerTab(
  host: ViewerTabHost,
  pageId: string,
  results: ViewerResults,
  index: number,
  saved: boolean,
): void {
  const videoPlayback = results.videoPlayback ?? new VideoPlaybackMemory();
  const count = results.batch?.count ?? results.images.length;
  const imageAt = (at: number) =>
    results.batch?.imageAt(at) ?? results.images[at];
  let shownIndex = clamp(index, count);
  // The tab is named after the result it was opened on, which its page id carries.
  const opened = pageId.slice("viewer:".length);
  const shown =
    results.images.find((image) => image.key === opened) ??
    imageAt(shownIndex)!;
  const unregister = host.register({
    id: pageId,
    title:
      shown.name ??
      results.provenance.nodeTitle(shown.runtimeId) ??
      UNNAMED_OUTPUT,
    icon: kindIcon(kindOf(shown.mediaType)),
    component: () => (
      <ViewerBody
        images={results.images}
        batch={results.batch}
        provenance={results.provenance}
        backendUrl={results.backendUrl}
        videoFacts={results.videoFacts}
        videoPlayback={videoPlayback}
        initialIndex={shownIndex}
        onIndexChange={(next) => {
          shownIndex = next;
          // Saved results leave out pictures held only in memory, so the position is found by key.
          const key = imageAt(next)?.key;
          if (saved)
            writeSavedViewerTabs((tabs) =>
              tabs.map((tab) => {
                const at =
                  tab.pageId === pageId
                    ? tab.results.findIndex((result) => result.key === key)
                    : -1;
                return at < 0 ? tab : { ...tab, index: at };
              }),
            );
        }}
      />
    ),
  });
  const unsubscribe = host.changed.subscribe((tabs) => {
    if (tabs.some((tab) => tab.id === `page:${pageId}`)) return;
    // A closing window unregisters its pages before their tabs leave; only a
    // tab the user closed is forgotten.
    if (saved && host.descriptor(pageId) !== undefined)
      writeSavedViewerTabs((tabs) =>
        tabs.filter((tab) => tab.pageId !== pageId),
      );
    unsubscribe();
    unregister();
  });
}

/**
 * Opens the shown result in a tab named after its file, or goes to the tab
 * already showing it. The tab keeps the results it was opened with. It comes
 * back when the project is reopened in this browser or app, and can move to
 * its own window, because its files are saved in browser storage.
 */
export function openViewerTab(
  host: ViewerTabHost,
  results: ViewerResults,
  index: number,
): void {
  const count = results.batch?.count ?? results.images.length;
  const shownIndex = clamp(index, count);
  const shown =
    results.batch?.imageAt(shownIndex) ?? results.images[shownIndex];
  if (shown === undefined) return;
  const pageId = `viewer:${shown.key}`;
  if (host.descriptor(pageId) === undefined) {
    const saved = savedViewerTab(pageId, results, shownIndex);
    if (saved !== undefined)
      writeSavedViewerTabs((tabs) => [
        ...tabs.filter((tab) => tab.pageId !== pageId),
        saved,
      ]);
    registerViewerTab(host, pageId, results, shownIndex, saved !== undefined);
  }
  host.open(pageId);
}

/**
 * Brings back the project's saved viewer tabs without moving focus. A tab
 * whose shown file is gone is forgotten; one the engine cannot answer for yet
 * stays saved for the next start.
 */
export async function restoreViewerTabs(
  host: ViewerTabHost,
  videoFactsFor: (backendUrl: string | undefined) => ViewerVideoFacts,
): Promise<void> {
  await Promise.all(
    readSavedViewerTabs().map(async (saved) => {
      const shown = saved.results[saved.index];
      if (shown === undefined || host.descriptor(saved.pageId) !== undefined)
        return;
      const status = await fetchRequest(shown.url, {
        method: "HEAD",
        expectedStatuses: [404, 410],
      }).then(
        (response) => response.status,
        () => undefined,
      );
      if (status === 404 || status === 410) {
        writeSavedViewerTabs((tabs) =>
          tabs.filter((tab) => tab.pageId !== saved.pageId),
        );
        return;
      }
      if (
        status === undefined ||
        status >= 400 ||
        host.descriptor(saved.pageId) !== undefined
      )
        return;
      registerViewerTab(
        host,
        saved.pageId,
        {
          images: saved.results,
          provenance: {
            backendId: saved.backendId,
            backendLabel: saved.backendLabel,
            backendAvailable: true,
            showBackend: saved.showBackend,
            workflowName: saved.workflowName,
            nodeTitle: (runtimeId) => saved.titles[runtimeId],
          },
          backendUrl: saved.backendUrl,
          videoFacts: videoFactsFor(saved.backendUrl),
        },
        saved.index,
        true,
      );
      host.open(saved.pageId, undefined, false);
    }),
  );
}

async function pictureBlob(
  image: ExecutedImage,
  signal?: AbortSignal,
): Promise<Blob> {
  if (image.load !== undefined) {
    const result = await image.load(signal ?? new AbortController().signal);
    if (!result.available) throw new Error(result.error);
    return new Blob([result.bytes], { type: result.mime });
  }
  const response = await fetchRequest(
    image.url,
    signal === undefined ? undefined : { signal },
  );
  if (!response.ok) throw new Error(`Image unavailable: ${response.status}`);
  return new Blob([await response.arrayBuffer()], { type: image.mediaType });
}

/** The clipboard takes pictures as PNG only. */
async function pngOf(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (png) =>
        png
          ? resolve(png)
          : reject(new Error("The picture could not be encoded.")),
      "image/png",
    ),
  );
}

const canCopyPictures = (): boolean =>
  typeof ClipboardItem !== "undefined" &&
  typeof navigator.clipboard?.write === "function";

/** "Outputs / renders" for `mounts/output/renders/picture.png`. */
function savedIn(
  virtualPath: string,
  message: (key: string) => string,
): string {
  const folders = virtualPath.split("/").slice(0, -1);
  if (folders[0] === "mounts") folders.shift();
  if (folders.length === 0) return "";
  return [assetPlaceLabel(folders[0]!, message), ...folders.slice(1)].join(
    " / ",
  );
}

/** Fit leaves a margin of this many pixels around the picture. */
const FIT_MARGIN = 16;
const fitScale = (
  box: { readonly width: number; readonly height: number },
  natural: { readonly width: number; readonly height: number },
): number =>
  box.width > 2 * FIT_MARGIN && box.height > 2 * FIT_MARGIN
    ? Math.min(
        (box.width - 2 * FIT_MARGIN) / natural.width,
        (box.height - 2 * FIT_MARGIN) / natural.height,
      )
    : 1;

interface Layer {
  readonly image: ExecutedImage;
  readonly alt: string;
  /** The letter a compared picture carries in its corner. */
  readonly mark?: "A" | "B";
  /** The right part of a split, cut at the split line. */
  readonly clipped?: boolean;
}

/** One picture area. Every pane of a viewer shares one zoom and one pan, so side by side moves together. */
function PicturePane(props: {
  readonly layers: readonly Layer[];
  readonly zoom: Zoom;
  readonly pan: { readonly x: number; readonly y: number };
  /** Where the split line is, in percent of the pane's width. */
  readonly split?: number | undefined;
  readonly onSplit?: (percent: number) => void;
  readonly naturalSize: (
    image: ExecutedImage,
  ) => { readonly width: number; readonly height: number } | undefined;
  readonly failure: (image: ExecutedImage) => string | undefined;
  readonly onLoad: (image: ExecutedImage, element: HTMLImageElement) => void;
  readonly onError: (image: ExecutedImage, message?: string) => void;
}) {
  const message = useAppMessage();
  let element!: HTMLDivElement;
  const [box, setBox] = createSolidSignal({ width: 0, height: 0 });
  onMount(() => {
    const measure = () =>
      setBox({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  });
  const drawnSize = (
    image: ExecutedImage,
  ): { width: number; height: number } | undefined => {
    const natural = props.naturalSize(image);
    if (natural === undefined || natural.width <= 0 || natural.height <= 0)
      return undefined;
    const scale = props.zoom !== "fit" ? props.zoom : fitScale(box(), natural);
    return { width: natural.width * scale, height: natural.height * scale };
  };
  const placement = (image: ExecutedImage) => {
    const size = drawnSize(image);
    return (
      size && {
        width: `${size.width}px`,
        height: `${size.height}px`,
        left: `calc(50% + ${props.pan.x}px)`,
        top: `calc(50% + ${props.pan.y}px)`,
      }
    );
  };
  /**
   * Each mark sits on its picture's top-left corner, except B in the split, which
   * sits top-right where B shows; both stay inside the pane when zoomed.
   */
  const paneStyle = (): JSX.CSSProperties => {
    const style: Record<string, string> =
      props.split === undefined ? {} : { "--viewer-split": `${props.split}%` };
    for (const layer of props.layers) {
      const size = layer.mark && drawnSize(layer.image);
      if (!layer.mark || !size) continue;
      const side = layer.mark.toLowerCase();
      style[`--viewer-mark-${side}-left`] = `${props.pan.x - size.width / 2}px`;
      style[`--viewer-mark-${side}-right`] =
        `${props.pan.x + size.width / 2}px`;
      style[`--viewer-mark-${side}-top`] = `${props.pan.y - size.height / 2}px`;
    }
    return style;
  };
  const dragSplit = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture?.(event.pointerId);
    const move = (next: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0)
        props.onSplit?.(
          Math.max(
            0,
            Math.min(100, ((next.clientX - rect.left) / rect.width) * 100),
          ),
        );
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  return (
    <div class="viewer-pane" ref={element} style={paneStyle()}>
      <For each={props.layers}>
        {(layer) => (
          <div
            class="viewer-layer"
            data-clipped={layer.clipped ? "" : undefined}
          >
            <Show
              when={props.failure(layer.image)}
              fallback={
                <ViewerImage
                  image={layer.image}
                  alt={layer.alt}
                  checker
                  fit={placement(layer.image) === undefined}
                  placement={placement(layer.image)}
                  onLoad={(image) => props.onLoad(layer.image, image)}
                  onError={(reason) => props.onError(layer.image, reason)}
                />
              }
            >
              {(reason) => (
                <div class="output-viewer-unavailable" role="alert">
                  <strong>{reason()}</strong>
                  <Show when={layer.image.name}>
                    <span>{layer.image.name}</span>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={layer.mark}>
              {(mark) => (
                <span class="viewer-mark" data-side={mark()}>
                  {mark()}
                </span>
              )}
            </Show>
          </div>
        )}
      </For>
      <Show when={props.split !== undefined}>
        {(_) => {
          const split = () => props.split ?? 50;
          return (
            <div
              class="viewer-split-line"
              role="slider"
              tabIndex={0}
              aria-label={message("viewer.compare.splitLine")}
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(split())}
              onPointerDown={dragSplit}
              onKeyDown={(event) => {
                const step = event.shiftKey ? 10 : 1;
                const next =
                  event.key === "ArrowLeft"
                    ? split() - step
                    : event.key === "ArrowRight"
                      ? split() + step
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? 100
                          : undefined;
                if (next === undefined) return;
                event.preventDefault();
                props.onSplit?.(Math.max(0, Math.min(100, next)));
              }}
            >
              <span class="viewer-split-grip" aria-hidden="true">
                <ProductIcon icon={ChevronLeft} />
                <ProductIcon icon={ChevronRight} />
              </span>
            </div>
          );
        }}
      </Show>
    </div>
  );
}

/** The small pictures along the bottom. Only the tiles in view are mounted, so a long batch loads a screenful. */
function ResultStrip(props: {
  readonly count: number;
  readonly imageAt: (index: number) => ExecutedImage | undefined;
  readonly shown: number;
  readonly compared?: { readonly a: number; readonly b: number } | undefined;
  readonly title: (image: ExecutedImage) => string;
  readonly failure: (image: ExecutedImage) => string | undefined;
  readonly onLoad: (image: ExecutedImage, element: HTMLImageElement) => void;
  readonly onError: (image: ExecutedImage, message?: string) => void;
  readonly onChoose: (index: number) => void;
}) {
  const message = useAppMessage();
  let scroller!: HTMLDivElement;
  const [view, setView] = createSolidSignal({ left: 0, width: 0 });
  const measure = () =>
    setView({ left: scroller.scrollLeft, width: scroller.clientWidth });
  onMount(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    const left = (props.compared?.b ?? props.shown) * TILE;
    const width = scroller.clientWidth;
    if (
      width <= 0 ||
      (left >= scroller.scrollLeft &&
        left + TILE <= scroller.scrollLeft + width)
    )
      return;
    scroller.scrollLeft = left - (width - TILE) / 2;
    measure();
  });
  const indexes = createMemo(() => {
    // Without layout (a hidden viewer) the tiles around the shown result stand in for the view.
    const width = view().width > 0 ? view().width : 960;
    const left =
      view().width > 0
        ? view().left
        : Math.max(0, props.shown * TILE - width / 2);
    const first = Math.max(0, Math.floor(left / TILE) - 4);
    const last = Math.min(props.count, Math.ceil((left + width) / TILE) + 4);
    return Array.from(
      { length: Math.max(0, last - first) },
      (_, offset) => first + offset,
    );
  });
  return (
    <>
      <div class="viewer-strip" ref={scroller} onScroll={measure}>
        <div
          class="viewer-strip-track"
          role="list"
          aria-label={message("viewer.results")}
          style={{
            width: `${props.count * TILE - (TILE - 64)}px`,
            "padding-left": `${(indexes()[0] ?? 0) * TILE}px`,
          }}
        >
          <For each={indexes()}>
            {(index) => {
              const image = () => props.imageAt(index);
              const mark = () =>
                props.compared === undefined
                  ? undefined
                  : index === props.compared.a
                    ? "A"
                    : index === props.compared.b
                      ? "B"
                      : undefined;
              return (
                <Show when={image()}>
                  {(item) => (
                    <div role="listitem">
                      <ProductButton
                        class="viewer-strip-tile"
                        type="button"
                        size="compact"
                        aria-label={`${props.title(item())}, ${message("outputs.image.position", { index: index + 1, count: props.count })}`}
                        aria-current={
                          props.compared === undefined && index === props.shown
                            ? "true"
                            : undefined
                        }
                        data-mark={mark()}
                        onClick={() => props.onChoose(index)}
                      >
                        <Show
                          when={kindOf(item().mediaType) === "picture"}
                          fallback={
                            <ProductIcon
                              icon={kindIcon(kindOf(item().mediaType))}
                            />
                          }
                        >
                          <Show
                            when={!props.failure(item())}
                            fallback={<ProductImageUnavailable />}
                          >
                            <ViewerImage
                              image={item()}
                              alt=""
                              checker
                              onLoad={(element) =>
                                props.onLoad(item(), element)
                              }
                              onError={(reason) =>
                                props.onError(item(), reason)
                              }
                            />
                          </Show>
                        </Show>
                        <Show when={mark()}>
                          {(letter) => (
                            <span class="viewer-mark" data-side={letter()}>
                              {letter()}
                            </span>
                          )}
                        </Show>
                      </ProductButton>
                    </div>
                  )}
                </Show>
              );
            }}
          </For>
        </div>
      </div>
      <ProductScrollbar />
    </>
  );
}

/**
 * The viewer: the shown result fills the window under one row of buttons,
 * with every result in a strip along the bottom. A modal and a page tab both
 * draw this; Close and Open as tab are offered only where they work.
 */
export function ViewerBody(
  props: ViewerResults & {
    readonly initialIndex: number;
    readonly initialVideoIndex?: number | undefined;
    /** Opens comparing the first two pictures side by side. */
    readonly initialSideBySide?: boolean;
    readonly onIndexChange?: (index: number) => void;
    readonly onClose?: (() => void) | undefined;
    readonly onOpenAsTab?: ((index: number) => void) | undefined;
  },
) {
  const message = useAppMessage();
  const videoPlayback = props.videoPlayback ?? new VideoPlaybackMemory();
  const count = () => props.batch?.count ?? props.images.length;
  const imageAt = (index: number): ExecutedImage | undefined =>
    props.batch?.imageAt(index) ?? props.images[index];
  const [index, setIndex] = createSolidSignal(
    clamp(props.initialIndex, count()),
  );
  // Owners hand over fresh copies of the same results; the shown one stays mounted while its key holds.
  const sameItem = (
    a: ExecutedImage | undefined,
    b: ExecutedImage | undefined,
  ) => a?.key === b?.key;
  const current = createMemo(
    () => imageAt(clamp(index(), count())),
    undefined,
    { equals: sameItem },
  );
  const kind = () => kindOf(current()?.mediaType ?? "");
  const [videoDownload, setVideoDownload] =
    createSolidSignal<NodePreview["download"]>();
  // Comparing lines up two pictures, so it is offered while a picture is shown and
  // another picture is among the results; videos and sounds are never A or B.
  const isPicture = (at: number) =>
    kindOf(imageAt(at)?.mediaType ?? "") === "picture";
  /** The nearest other picture from `from` in the direction of `delta`. */
  const pictureFrom = (from: number, delta: number): number | undefined => {
    for (let at = from; at >= 0 && at < count(); at += delta)
      if (at !== index() && isPicture(at)) return at;
    return undefined;
  };
  const otherPicture = () =>
    pictureFrom(index() + 1, 1) ?? pictureFrom(index() - 1, -1);
  const comparable = createMemo(
    () =>
      kind() === "picture" &&
      count() > 1 &&
      (props.batch !== undefined ||
        props.images.filter((image) => kindOf(image.mediaType) === "picture")
          .length > 1),
  );
  const [compare, setCompare] = createSolidSignal<
    { readonly layout: "split" | "side"; readonly b: number } | undefined
  >(
    props.initialSideBySide === true && comparable()
      ? { layout: "side", b: otherPicture() ?? index() }
      : undefined,
  );
  const [split, setSplit] = createSolidSignal(50);
  const [zoom, setZoom] = createSolidSignal<Zoom>("fit");
  const [pan, setPan] = createSolidSignal({ x: 0, y: 0 });
  const [details, setDetails] = createSolidSignal(false);
  const [failures, setFailures] = createSolidSignal<
    ReadonlyMap<string, string>
  >(new Map());
  const [sizes, setSizes] = createSolidSignal<
    ReadonlyMap<string, { readonly width: number; readonly height: number }>
  >(new Map());
  const [lengths, setLengths] = createSolidSignal<ReadonlyMap<string, number>>(
    new Map(),
  );
  const [rates, setRates] = createSolidSignal<ReadonlyMap<string, number>>(
    new Map(),
  );
  const [inspections, setInspections] = createSolidSignal<
    ReadonlyMap<string, VideoInspection | undefined>
  >(new Map());
  const remember = <T,>(
    set: (
      update: (map: ReadonlyMap<string, T>) => ReadonlyMap<string, T>,
    ) => void,
    key: string,
    value: T,
  ) => set((map) => new Map([...map].slice(-63)).set(key, value));
  const failure = (image: ExecutedImage) => failures().get(image.key);
  const markFailed = (
    image: ExecutedImage,
    reason = message("viewer.unavailable"),
  ) => remember(setFailures, image.key, reason);
  const recordSize = (image: ExecutedImage, element: HTMLImageElement) => {
    if (element.naturalWidth > 0 && element.naturalHeight > 0)
      remember(setSizes, image.key, {
        width: element.naturalWidth,
        height: element.naturalHeight,
      });
  };
  const pictureB = createMemo(
    () => {
      const state = compare();
      return state === undefined ? undefined : imageAt(clamp(state.b, count()));
    },
    undefined,
    { equals: sameItem },
  );
  createEffect(() => {
    if (index() >= count()) setIndex(Math.max(0, count() - 1));
  });
  createEffect(() => props.onIndexChange?.(index()));

  const resetView = () =>
    batch(() => {
      setZoom("fit");
      setPan({ x: 0, y: 0 });
    });
  const show = (next: number) => {
    const target = clamp(next, count());
    if (target === index()) return;
    batch(() => {
      setIndex(target);
      resetView();
    });
  };
  const step = (delta: number) => {
    const state = compare();
    if (state === undefined) show(index() + delta);
    else {
      const next = pictureFrom(state.b + delta, delta);
      if (next !== undefined) setCompare({ ...state, b: next });
    }
    // Stepping can remove the focused control, such as a player; the viewer keeps the keys.
    if (
      document.activeElement === null ||
      document.activeElement === document.body
    )
      viewer.focus({ preventScroll: true });
  };
  const choose = (next: number) => {
    const state = compare();
    if (state === undefined) show(next);
    else if (!isPicture(next))
      batch(() => {
        setCompare(undefined);
        show(next);
      });
    else if (next !== index()) setCompare({ ...state, b: next });
  };
  const toggleCompare = () => {
    const b = otherPicture();
    if (compare() !== undefined || b === undefined) {
      setCompare(undefined);
      return;
    }
    setCompare({ layout: "split", b });
  };

  // Show in folder, where the desktop app can open the saved file's folder.
  const [canReveal, setCanReveal] = createSolidSignal(false);
  const [revealing, setRevealing] = createSolidSignal(false);
  const [revealFailed, setRevealFailed] = createSolidSignal(false);
  createEffect(() => {
    const image = current();
    const backendUrl = props.backendUrl;
    const available = props.provenance.backendAvailable;
    const bridge = desktopFileBridge();
    let currentRequest = true;
    onCleanup(() => {
      currentRequest = false;
    });
    setCanReveal(false);
    setRevealFailed(false);
    if (
      !available ||
      backendUrl === undefined ||
      !image?.virtualPath ||
      !/^blake3:[a-f0-9]{64}$/.test(image.digest ?? "") ||
      !bridge?.revealFile
    )
      return;
    const url = new URL(backendUrl || "/", window.location.href).href;
    void bridge
      .fileCapabilities(url)
      .then((capabilities) => {
        if (currentRequest) setCanReveal(capabilities.reveal === true);
      })
      .catch(() => undefined);
  });
  const reveal = async (): Promise<void> => {
    const image = current();
    const backendUrl = props.backendUrl;
    const bridge = desktopFileBridge();
    if (
      !canReveal() ||
      revealing() ||
      backendUrl === undefined ||
      !image?.digest ||
      !bridge?.revealFile
    )
      return;
    setRevealing(true);
    setRevealFailed(false);
    try {
      await bridge.revealFile(
        new URL(backendUrl || "/", window.location.href).href,
        {
          digest: image.digest,
          scope: "local",
          project: activeProjectId(),
        },
      );
    } catch {
      setRevealFailed(true);
    } finally {
      setRevealing(false);
    }
  };

  const copy = (image: ExecutedImage) =>
    navigator.clipboard.write([
      new ClipboardItem({ "image/png": pictureBlob(image).then(pngOf) }),
    ]);
  const download = (
    image: ExecutedImage,
  ): NonNullable<NodePreview["download"]> | undefined => {
    if (image.media !== undefined && image.mediaType.startsWith("video/"))
      return videoDownload();
    const name =
      image.name ??
      `${props.provenance.nodeTitle(image.runtimeId) ?? UNNAMED_OUTPUT}.${(image.mediaType.split("/").at(-1) ?? "png").replace(/^x-/, "")}`;
    const media = image.media?.download;
    if (media !== undefined) return media;
    if (image.load !== undefined)
      return {
        src: image.url || "#",
        name,
        load: (signal) => pictureBlob(image, signal),
      };
    return image.url ? { src: image.url, name } : undefined;
  };

  const title = (image: ExecutedImage) => {
    const name =
      image.mediaType.startsWith("video/") && image.media !== undefined
        ? originalVideoDownload(image, inspections().get(image.key))?.name
        : image.name;
    return (
      name ?? props.provenance.nodeTitle(image.runtimeId) ?? UNNAMED_OUTPUT
    );
  };
  const facts = createMemo(() => {
    const image = current();
    if (image === undefined) return [];
    const size = sizes().get(image.key);
    const length = lengths().get(image.key);
    const rate = rates().get(image.key);
    return [
      kind() === "sound" || size === undefined
        ? undefined
        : `${size.width} x ${size.height}`,
      format(image, inspections().get(image.key)),
      kind() !== "picture" && (length ?? 0) > 0 ? clock(length!) : undefined,
      kind() === "video" && rate !== undefined
        ? message("videoPreview.fps", { rate: Number(rate.toFixed(3)) })
        : undefined,
      count() > 1 && compare() === undefined
        ? message("outputs.image.position", {
            index: index() + 1,
            count: count(),
          })
        : undefined,
    ].filter((fact): fact is string => fact !== undefined && fact !== "");
  });
  const zoomLabel = () => {
    const value = zoom();
    return value === "fit"
      ? message("viewer.zoom.fit")
      : `${Math.round(value * 100)}%`;
  };

  // The wheel zooms around the pointer; a drag moves the picture.
  const paneScale = (
    pane: HTMLElement,
    image: ExecutedImage | undefined,
  ): number | undefined => {
    const natural = image === undefined ? undefined : sizes().get(image.key);
    if (natural === undefined) return undefined;
    const value = zoom();
    return value !== "fit"
      ? value
      : fitScale(
          { width: pane.clientWidth, height: pane.clientHeight },
          natural,
        );
  };
  const onWheel = (event: WheelEvent) => {
    const pane = (event.target as Element | null)?.closest<HTMLElement>(
      ".viewer-pane",
    );
    const image = current();
    if (!pane || image === undefined || kind() !== "picture") return;
    const before = paneScale(pane, image);
    if (before === undefined || !(before > 0)) return;
    event.preventDefault();
    const after = Math.max(
      0.02,
      Math.min(32, before * Math.exp(-event.deltaY * 0.0015)),
    );
    const rect = pane.getBoundingClientRect();
    const cx = event.clientX - (rect.left + rect.width / 2);
    const cy = event.clientY - (rect.top + rect.height / 2);
    const { x, y } = pan();
    batch(() => {
      setZoom(after);
      setPan({
        x: cx - (cx - x) * (after / before),
        y: cy - (cy - y) * (after / before),
      });
    });
  };
  const onPointerDown = (event: PointerEvent) => {
    if (
      event.button !== 0 ||
      kind() !== "picture" ||
      !(event.target as Element).closest(".viewer-pane")
    )
      return;
    // Cancelling the press keeps the browser from focusing the viewer, which the arrow keys need.
    event.preventDefault();
    viewer.focus({ preventScroll: true });
    const stage = event.currentTarget as HTMLElement;
    stage.setPointerCapture?.(event.pointerId);
    let last = { x: event.clientX, y: event.clientY };
    const move = (next: PointerEvent) => {
      const delta = { x: next.clientX - last.x, y: next.clientY - last.y };
      last = { x: next.clientX, y: next.clientY };
      setPan((value) => ({ x: value.x + delta.x, y: value.y + delta.y }));
    };
    const end = () => {
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", end);
      stage.removeEventListener("pointercancel", end);
    };
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", end);
    stage.addEventListener("pointercancel", end);
  };

  let viewer!: HTMLDivElement;
  // Autofocus applies only in a dialog; a viewer opened as a tab takes focus itself.
  onMount(() => {
    if (document.activeElement === document.body)
      viewer.focus({ preventScroll: true });
  });
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
    )
      return;
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement
    )
      return;
    if (
      target instanceof Element &&
      target.closest('[role="slider"], [role="menu"]')
    )
      return;
    event.preventDefault();
    step(event.key === "ArrowRight" ? 1 : -1);
  };

  const paneProps = {
    get zoom() {
      return zoom();
    },
    get pan() {
      return pan();
    },
    naturalSize: (image: ExecutedImage) => sizes().get(image.key),
    failure,
    onLoad: recordSize,
    onError: (image: ExecutedImage, reason?: string) =>
      markFailed(image, reason),
  };

  return (
    <div
      class="viewer"
      data-testid="viewer"
      ref={viewer}
      tabIndex={-1}
      autofocus
      onKeyDown={onKeyDown}
    >
      <div class="viewer-top">
        <div class="viewer-title">
          <Show when={current()}>
            {(image) => <span class="viewer-name">{title(image())}</span>}
          </Show>
          <span class="viewer-facts" data-testid="output-viewer-position">
            <For each={facts()}>{(fact) => <span>{fact}</span>}</For>
          </span>
        </div>
        <div
          class="viewer-actions"
          role="toolbar"
          aria-label={message("viewer.actions")}
        >
          <Show when={comparable()}>
            <SharedProductButton
              icon={GitCompare}
              aria-pressed={compare() !== undefined}
              onClick={toggleCompare}
            >
              {message("viewer.compare")}
            </SharedProductButton>
          </Show>
          <Show when={compare()}>
            {(state) => (
              <span
                class="viewer-segment"
                role="group"
                aria-label={message("viewer.compare.layout")}
              >
                <ProductIconButton
                  fill="outline"
                  icon={SquareSplitHorizontal}
                  label={message("viewer.compare.split")}
                  aria-pressed={state().layout === "split"}
                  onClick={() => setCompare({ ...state(), layout: "split" })}
                />
                <ProductIconButton
                  fill="outline"
                  icon={Columns2}
                  label={message("viewer.compare.sideBySide")}
                  aria-pressed={state().layout === "side"}
                  onClick={() => setCompare({ ...state(), layout: "side" })}
                />
              </span>
            )}
          </Show>
          <Show when={current() !== undefined && kind() === "picture"}>
            <ProductMenu
              label={message("viewer.zoom")}
              labelContent={zoomLabel()}
              align="end"
              items={[
                {
                  label: message("viewer.zoom.fit"),
                  checked: zoom() === "fit",
                  onSelect: resetView,
                },
                ...ZOOM_STEPS.map((value) => ({
                  label: `${value * 100}%`,
                  checked: zoom() === value,
                  onSelect: () =>
                    batch(() => {
                      setZoom(value);
                      setPan({ x: 0, y: 0 });
                    }),
                })),
              ]}
            />
          </Show>
          <Show
            when={
              current() !== undefined &&
              kind() === "picture" &&
              canCopyPictures()
                ? current()
                : undefined
            }
          >
            {(image) => (
              <ProductCopyButton
                fill="outline"
                iconOnly
                label={message("viewer.copy")}
                copy={() => copy(image())}
              />
            )}
          </Show>
          <Show
            when={current() === undefined ? undefined : download(current()!)}
            keyed
          >
            {(file) => (
              <PreviewDownload
                download={file}
                label={message("viewer.download")}
                icon={Download}
              />
            )}
          </Show>
          <Show when={current()}>
            <ProductIconButton
              fill="outline"
              icon={Info}
              label={message("viewer.details")}
              aria-pressed={details()}
              onClick={() => setDetails(!details())}
            />
          </Show>
          <Show when={props.onOpenAsTab}>
            {(open) => (
              <ProductIconButton
                fill="outline"
                icon={PanelTop}
                label={message("settingsDialog.openAsTab")}
                onClick={() => open()(index())}
              />
            )}
          </Show>
          <Show when={props.onClose}>
            {(close) => (
              <ProductIconButton
                fill="outline"
                icon={X}
                label={message("viewer.close")}
                data-testid="modal-close"
                onClick={() => close()()}
              />
            )}
          </Show>
        </div>
      </div>
      <div class="viewer-main" data-details={details() ? "" : undefined}>
        <Show
          when={current()}
          keyed
          fallback={
            <div class="output-viewer-unavailable" role="alert">
              {message("viewer.empty")}
            </div>
          }
        >
          {(image) => (
            <div
              class="viewer-stage"
              data-testid="output-viewer-image"
              data-media={
                kind() === "picture"
                  ? undefined
                  : kind() === "video"
                    ? "video"
                    : "audio"
              }
              data-scale={
                kind() === "picture"
                  ? zoom() === "fit"
                    ? "fit"
                    : String(Math.round((zoom() as number) * 100))
                  : undefined
              }
              style={
                kind() === "video" && sizes().has(image.key)
                  ? {
                      "--viewer-video-aspect": `${sizes().get(image.key)!.width} / ${sizes().get(image.key)!.height}`,
                    }
                  : undefined
              }
              onWheel={onWheel}
              onPointerDown={onPointerDown}
            >
              <Show
                when={kind() === "picture"}
                fallback={
                  <Show
                    when={!failure(image)}
                    fallback={
                      <div class="output-viewer-unavailable" role="alert">
                        <strong>{failure(image)}</strong>
                        <Show when={image.name}>
                          <span>{image.name}</span>
                        </Show>
                      </div>
                    }
                  >
                    <ViewerMedia
                      item={image}
                      videoPlayback={videoPlayback}
                      initialIndex={props.initialVideoIndex}
                      onDownload={setVideoDownload}
                      onInspectionChange={(inspection) =>
                        remember(setInspections, image.key, inspection)
                      }
                      onDimensions={(size) => {
                        if (size.width > 0 && size.height > 0)
                          remember(setSizes, image.key, size);
                      }}
                      onDuration={(seconds) =>
                        remember(setLengths, image.key, seconds)
                      }
                      onFrameRate={(fps) => remember(setRates, image.key, fps)}
                      onError={(reason) => markFailed(image, reason)}
                      videoFacts={props.videoFacts}
                    />
                  </Show>
                }
              >
                <Show
                  when={compare()}
                  fallback={
                    <PicturePane
                      {...paneProps}
                      layers={[
                        {
                          image,
                          alt: executedImageLabel(image, index(), count()),
                        },
                      ]}
                    />
                  }
                >
                  {(state) => (
                    <Show
                      when={state().layout === "split"}
                      fallback={
                        <div class="viewer-side">
                          <PicturePane
                            {...paneProps}
                            layers={[
                              {
                                image,
                                alt: executedImageLabel(
                                  image,
                                  index(),
                                  count(),
                                ),
                                mark: "A",
                              },
                            ]}
                          />
                          <Show when={pictureB()}>
                            {(b) => (
                              <PicturePane
                                {...paneProps}
                                layers={[
                                  {
                                    image: b(),
                                    alt: executedImageLabel(
                                      b(),
                                      state().b,
                                      count(),
                                    ),
                                    mark: "B",
                                  },
                                ]}
                              />
                            )}
                          </Show>
                        </div>
                      }
                    >
                      <PicturePane
                        {...paneProps}
                        split={split()}
                        onSplit={setSplit}
                        layers={[
                          {
                            image,
                            alt: executedImageLabel(image, index(), count()),
                            mark: "A",
                          },
                          ...(pictureB() === undefined
                            ? []
                            : [
                                {
                                  image: pictureB()!,
                                  alt: executedImageLabel(
                                    pictureB()!,
                                    state().b,
                                    count(),
                                  ),
                                  mark: "B" as const,
                                  clipped: true,
                                },
                              ]),
                        ]}
                      />
                    </Show>
                  )}
                </Show>
              </Show>
              {/* With several results both arrows are drawn; the one at an end is dimmed. */}
              <Show when={compare() === undefined && count() > 1}>
                <span class="viewer-arrow" data-side="previous">
                  <ProductIconButton
                    fill="outline"
                    icon={ChevronLeft}
                    label={message("viewer.previous")}
                    disabled={index() <= 0}
                    onClick={() => step(-1)}
                  />
                </span>
                <span class="viewer-arrow" data-side="next">
                  <ProductIconButton
                    fill="outline"
                    icon={ChevronRight}
                    label={message("viewer.next")}
                    disabled={index() >= count() - 1}
                    onClick={() => step(1)}
                  />
                </span>
              </Show>
            </div>
          )}
        </Show>
        <Show when={details() ? current() : undefined}>
          {(image) => (
            <>
              <aside
                class="viewer-details"
                aria-label={message("viewer.details")}
              >
                <dl class="output-facts">
                  <div>
                    <dt>{message("viewer.fact.name")}</dt>
                    <dd>{title(image())}</dd>
                  </div>
                  <div>
                    <dt>{message("viewer.fact.kind")}</dt>
                    <dd>
                      {kindOf(image().mediaType) === "video" &&
                      format(image(), inspections().get(image().key)) === ""
                        ? message("assets.kind.video")
                        : message(`viewer.kind.${kindOf(image().mediaType)}`, {
                            format: format(
                              image(),
                              inspections().get(image().key),
                            ),
                          }).trim()}
                    </dd>
                  </div>
                  <Show
                    when={
                      kindOf(image().mediaType) === "sound"
                        ? undefined
                        : sizes().get(image().key)
                    }
                  >
                    {(size) => (
                      <div>
                        <dt>{message("assets.fact.size")}</dt>
                        <dd>
                          {size().width} x {size().height}
                        </dd>
                      </div>
                    )}
                  </Show>
                  <Show
                    when={
                      kindOf(image().mediaType) !== "picture" &&
                      (lengths().get(image().key) ?? 0) > 0
                    }
                  >
                    <div>
                      <dt>{message("outputs.media.length")}</dt>
                      <dd>{clock(lengths().get(image().key)!)}</dd>
                    </div>
                  </Show>
                  <Show
                    when={
                      image().virtualPath
                        ? savedIn(image().virtualPath!, message)
                        : ""
                    }
                  >
                    {(place) => (
                      <div>
                        <dt>{message("viewer.fact.savedIn")}</dt>
                        <dd>{place()}</dd>
                      </div>
                    )}
                  </Show>
                  <Show when={props.provenance.nodeTitle(image().runtimeId)}>
                    {(node) => (
                      <div>
                        <dt>{message("viewer.fact.madeBy")}</dt>
                        <dd>{node()}</dd>
                      </div>
                    )}
                  </Show>
                  <Show when={props.provenance.workflowName}>
                    {(workflow) => (
                      <div>
                        <dt>{message("viewer.fact.workflow")}</dt>
                        <dd>{workflow()}</dd>
                      </div>
                    )}
                  </Show>
                  <Show when={props.provenance.showBackend}>
                    <div>
                      <dt>{message("viewer.fact.backend")}</dt>
                      <dd>{props.provenance.backendLabel}</dd>
                    </div>
                  </Show>
                </dl>
                <Show when={canReveal()}>
                  <SharedProductButton
                    icon={FolderOpen}
                    density="panel"
                    pending={revealing()}
                    onClick={() => void reveal()}
                  >
                    {message("outputFile.showInFolder")}
                  </SharedProductButton>
                </Show>
                <Show when={revealFailed()}>
                  <ProductNotice tone="error">
                    {message("outputFile.revealFailed")}
                  </ProductNotice>
                </Show>
              </aside>
              <ProductScrollbar />
            </>
          )}
        </Show>
      </div>
      <Show when={count() > 1}>
        <ResultStrip
          count={count()}
          imageAt={imageAt}
          shown={index()}
          title={title}
          compared={
            compare() === undefined
              ? undefined
              : { a: index(), b: compare()!.b }
          }
          failure={failure}
          onLoad={recordSize}
          onError={(image, reason) => markFailed(image, reason)}
          onChoose={choose}
        />
      </Show>
    </div>
  );
}

export function ExecutedImageViewer(
  props: ViewerResults & {
    readonly initialIndex: number;
    readonly initialVideoIndex?: number | undefined;
    readonly initialMode?: "single" | "side-by-side";
    /** Where Open as tab moves the viewer; without it the viewer offers no tab. */
    readonly tabs?: ViewerTabHost | undefined;
    readonly onRequestClose: () => void;
  },
) {
  const message = useAppMessage();
  const pageZoom = Math.max(
    1,
    Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1,
  );
  return (
    <ModalSurface
      bare
      title={message("viewer.title")}
      modalId="execution-images"
      testId="output-viewer"
      ref={(element) => {
        element.style.width = `calc(100vw / ${pageZoom} - 16px)`;
        element.style.height = `calc(100vh / ${pageZoom} - 16px)`;
      }}
      onRequestClose={props.onRequestClose}
    >
      <ViewerBody
        images={props.images}
        batch={props.batch}
        provenance={props.provenance}
        backendUrl={props.backendUrl}
        videoFacts={props.videoFacts}
        videoPlayback={props.videoPlayback}
        initialIndex={props.initialIndex}
        initialVideoIndex={props.initialVideoIndex}
        initialSideBySide={props.initialMode === "side-by-side"}
        onClose={props.onRequestClose}
        onOpenAsTab={
          props.tabs === undefined
            ? undefined
            : (index) => {
                openViewerTab(
                  props.tabs!,
                  {
                    images: props.images,
                    batch: props.batch,
                    provenance: props.provenance,
                    backendUrl: props.backendUrl,
                    videoFacts: props.videoFacts,
                    videoPlayback: props.videoPlayback,
                  },
                  index,
                );
                props.onRequestClose();
              }
        }
      />
    </ModalSurface>
  );
}
