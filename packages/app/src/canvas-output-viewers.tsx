import { createEffect, createMemo, createSignal as createSolidSignal, Show, type Accessor } from "solid-js"
import { type NodePreview } from "@dinkster/canvas"
import { ExecutedImageViewer, executionOutputProvenance, openViewerTab, viewerVideoFacts, type ExecutionOutputProvenance } from "./ExecutedImageViewer.js"
import type { ExecutedImage } from "./executed-image-inventory.js"
import { type AppState, type Tab } from "./app-state.js"
import type { ExecutedImagePreview } from "./scene-overlays.js"

/** What the canvas media and output viewers read from CanvasHost. */
export interface CanvasOutputViewersHost {
  readonly props: { readonly app: AppState };
  readonly activeTab: () => Tab | undefined;
  // Provenance reads these three only to follow runs, pins and backends.
  readonly executions: () => unknown;
  readonly overlayPins: () => unknown;
  readonly backendsTick: () => unknown;
  readonly outputImagePreviewFor: (
    key: string,
  ) => { readonly output: ExecutedImagePreview; readonly title: string } | undefined;
  readonly playbackScopeFor: (id: string) => string;
  readonly mediaPreviewById: Accessor<
    ReadonlyMap<string, { readonly title: string; readonly media: NodePreview; readonly sourceKey: string | undefined }>
  >;
}

/**
 * The full-window viewers a node preview opens: the media viewer for a node's
 * video or sound, and the output viewer for a node's output pictures. Each
 * owns which item is open, closes itself when that item goes away, and
 * returns focus to the control that opened it. CanvasHost calls this once
 * during setup and renders the returned viewers.
 */
export function createCanvasOutputViewers(host: CanvasOutputViewersHost) {
  const {
    props,
    activeTab,
    executions,
    overlayPins,
    backendsTick,
    outputImagePreviewFor,
    mediaPreviewById,
  } = host;
  const [outputViewerKey, setOutputViewerKey] = createSolidSignal<string>();
  const outputViewerPreview = createMemo(() => {
    const key = outputViewerKey();
    return key === undefined ? undefined : outputImagePreviewFor(key);
  });
  const outputViewerProvenance = (): ExecutionOutputProvenance | undefined => {
    executions();
    overlayPins();
    backendsTick();
    const tab = activeTab();
    const execution =
      tab === undefined ? undefined : props.app.executionForTab(tab);
    if (execution === undefined) return undefined;
    return executionOutputProvenance(
      execution,
      props.app.backendFor(execution.ref.connection),
      props.app.backends.get().length > 1,
    );
  };
  const outputViewer = createMemo(() => {
    const preview = outputViewerPreview();
    const provenance = preview?.output.images[0]?.media?.file ? mediaViewerProvenance(preview.title) : outputViewerProvenance();
    return preview === undefined || provenance === undefined
      ? undefined
      : { preview, provenance };
  });
  const closeOutputViewer = (): void => {
    const key = outputViewerKey();
    setOutputViewerKey(undefined);
    if (key === undefined) return;
    queueMicrotask(() => {
      const pager = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="node-output-pager"]',
        ),
      ].find((element) => element.dataset["outputKey"] === key);
      pager?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
    });
  };
  createEffect(() => {
    if (outputViewerKey() !== undefined && outputViewerPreview() === undefined)
      setOutputViewerKey(undefined);
  });
  // Open on a node's video or sound shows the media the node plays now. The
  // item stays the same object while that media does, so a preview refresh
  // does not restart the viewer's player.
  const [mediaViewerId, setMediaViewerId] = createSolidSignal<string>();
  const [mediaViewerIndex, setMediaViewerIndex] = createSolidSignal(0);
  type MediaItem = { readonly item: ExecutedImage; readonly title: string }
  const mediaFor = (id: string | undefined, previous?: MediaItem): MediaItem | undefined => {
    const current = id === undefined ? undefined : mediaPreviewById().get(id);
    const media = current?.media;
    if (
      id === undefined ||
      current === undefined ||
      media?.src === undefined ||
      (media.kind !== "video" && media.kind !== "audio")
    )
      return undefined;
    const file = media.file ?? media.download?.file;
    if (
      previous?.item.runtimeId === id &&
      previous.item.media?.src === media.src &&
      previous.item.name === file?.name &&
      previous.item.media?.download?.authority === media.download?.authority &&
      previous.item.media?.audio?.identity === media.audio?.identity &&
      previous.title === current.title
    )
      return previous;
    return {
      title: current.title,
      item: {
        key: JSON.stringify([host.playbackScopeFor(id), current.sourceKey]),
        runtimeId: id,
        outputId: "preview",
        descriptorIndex: 0,
        url: media.src,
        kind: "asset",
        mediaType:
          media.mime?.startsWith(`${media.kind}/`) === true
            ? media.mime
            : `${media.kind}/${media.kind === "video" ? "mp4" : "wav"}`,
        media,
        ...(file && { name: file.name }),
      },
    };
  };
  const mediaViewerItem = createMemo<MediaItem | undefined>(previous => mediaFor(mediaViewerId(), previous))
  const mediaViewerProvenance = (title: string): ExecutionOutputProvenance => {
    const base = outputViewerProvenance();
    return {
      backendId: base?.backendId ?? "",
      backendLabel: base?.backendLabel ?? "",
      backendAvailable: base?.backendAvailable ?? false,
      showBackend: base?.showBackend ?? false,
      workflowName: base?.workflowName ?? activeTab()?.title ?? "",
      nodeTitle: () => title,
    };
  };
  const closeMediaViewer = (): void => {
    const id = mediaViewerId();
    setMediaViewerId(undefined);
    if (id === undefined) return;
    queueMicrotask(() => {
      const overlay = [
        ...document.querySelectorAll<HTMLElement>(".node-media-overlay"),
      ].find((element) => element.dataset["nodeId"] === id);
      overlay?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
    });
  };
  createEffect(() => {
    if (mediaViewerId() !== undefined && mediaViewerItem() === undefined)
      setMediaViewerId(undefined);
  });
  const viewers = () => (
    <>
      <Show when={mediaViewerItem()}>
        {(viewer) => (
          <ExecutedImageViewer
            images={[viewer().item]}
            videoPlayback={props.app.videoPlayback}
            initialIndex={0}
            initialVideoIndex={mediaViewerIndex()}
            provenance={mediaViewerProvenance(viewer().title)}
            tabs={props.app.pages}
            backendUrl={
              props.app.backends
                .get()
                .find(
                  (backend) =>
                    backend.id === outputViewerProvenance()?.backendId,
                )?.baseUrl
            }
            onRequestClose={closeMediaViewer}
          />
        )}
      </Show>
      <Show when={outputViewerKey()} keyed>
        {(_outputKey) => (
          <Show when={outputViewer()}>
            {(viewer) => (
              <ExecutedImageViewer
                images={viewer().preview.output.images}
                videoPlayback={props.app.videoPlayback}
                batch={viewer().preview.output.batch}
                initialIndex={viewer().preview.output.index}
                provenance={viewer().provenance}
                videoFacts={viewerVideoFacts(props.app.backends.get().find(backend => backend.id === viewer().provenance.backendId)?.fileFacts)}
                tabs={props.app.pages}
                backendUrl={
                  props.app.backends
                    .get()
                    .find(
                      (backend) => backend.id === viewer().provenance.backendId,
                    )?.baseUrl
                }
                onRequestClose={closeOutputViewer}
              />
            )}
          </Show>
        )}
      </Show>
    </>
  );
  return {
    openMediaTab(id: string, initialVideoIndex: number) {
      const selected = mediaFor(id)
      if (selected) openViewerTab(props.app.pages, { images: [selected.item], initialVideoIndex,
        provenance: mediaViewerProvenance(selected.title), videoPlayback: props.app.videoPlayback }, 0)
    },
    openOutputTab(key: string) {
      const preview = outputImagePreviewFor(key)
      const output = preview?.output
      const provenance = preview?.output.images[0]?.media?.file ? mediaViewerProvenance(preview.title) : outputViewerProvenance()
      if (output && provenance) openViewerTab(props.app.pages, { images: output.images, batch: output.batch,
        provenance, videoPlayback: props.app.videoPlayback, backendUrl: props.app.backends.get().find(b => b.id === provenance.backendId)?.baseUrl }, output.index)
    },
    outputViewerKey,
    setOutputViewerKey,
    setMediaViewerId,
    setMediaViewerIndex,
    viewers,
  };
}
