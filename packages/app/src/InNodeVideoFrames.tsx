import type { WidgetParts } from "@dinkster/core";
import { fetchRequest, requestWithDeadline } from "@dinkster/client";
import {
  asNodeId,
  asPortId,
  companionSourceOf,
  defaultValuesOf,
  isAssetRefValue,
  parseTypedLiteralWire,
  type Json,
} from "@dinkster/core";
import {
  CanvasEditorButtons,
  CanvasEditorControls,
  CanvasEditorLine,
  CanvasEditorNote,
  CanvasEditorPicture,
} from "@dinkster/ui";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { AppState, Tab } from "./app-state.js";
import { editorInputSource } from "./in-node-editor-source.js";
import {
  applyMediaEdits,
  mediaBeforeRun,
  type MediaEdit,
} from "./media-before-run.js";
import { videoTiming } from "./video-preview.js";
import { useAppMessage } from "./locale.js";

interface FramePicture {
  readonly count: number;
  readonly width: number;
  readonly height: number;
  readonly frame: (index: number) => Promise<ImageBitmap | undefined>;
}

/** File pictures use the same upstream edits and frame indices as execution. */
export async function openVideoFramesPicture(
  app: AppState,
  tab: Tab,
  at: {
    graphId: string;
    nodeId: string;
    parts: WidgetParts;
    edit: Extract<MediaEdit, { kind: "frames" }>;
  },
  signal: AbortSignal,
): Promise<FramePicture | string | undefined> {
  const inputId = at.parts.reads["video"];
  const graph = tab.store.doc.graphs[at.graphId];
  const resolve = app.registryForTab(tab)?.resolve;
  const backend = app.backendForTab(tab);
  if (!inputId || !graph || !resolve || backend.protocol !== "dinkster")
    return undefined;
  const input = editorInputSource(app, tab, { ...at, inputId }, signal);
  const source = companionSourceOf(
    graph,
    { node: asNodeId(at.nodeId), tap: asPortId(inputId) },
    undefined,
    (id, field) => {
      const node = graph.nodes[id],
        schema = node && resolve(node.type);
      return schema
        ? (defaultValuesOf(schema)[field] as Json | undefined)
        : undefined;
    },
    resolve,
  );
  const literal =
    source?.kind === "literal"
      ? (parseTypedLiteralWire(source.value)?.value ?? source.value)
      : undefined;
  const chosen = isAssetRefValue(literal)
    ? { asset: literal, edits: [] }
    : mediaBeforeRun(graph, resolve, { nodeId: at.nodeId, inputId });
  if (chosen) {
    await backend.fileFacts.ensure(chosen.asset.digest);
    if (signal.aborted) return undefined;
    const facts = backend.fileFacts.read(chosen.asset.digest);
    if (!facts?.width || !facts.height || !facts.fps) return undefined;
    const media = applyMediaEdits(
      {
        ...facts,
        width: facts.width,
        height: facts.height,
        ...(facts.frames === undefined ? {} : { frameCount: facts.frames }),
      },
      [...chosen.edits, at.edit],
    );
    if (typeof media === "string") return media;
    if (!media.frames?.length) return undefined;
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    signal.addEventListener(
      "abort",
      () => {
        video.pause();
        video.removeAttribute("src");
        video.load();
      },
      { once: true },
    );
    const wait = (event: "loadeddata" | "seeked", start: () => void) =>
      requestWithDeadline(
        (signal) =>
          new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              video.removeEventListener(event, done);
              video.removeEventListener("error", failed);
              signal.removeEventListener("abort", aborted);
            };
            const done = () => {
              cleanup();
              resolve();
            };
            const failed = () => {
              cleanup();
              reject(new Error("The video frame could not be read"));
            };
            const aborted = () => {
              cleanup();
              reject(signal.reason);
            };
            video.addEventListener(event, done);
            video.addEventListener("error", failed);
            signal.addEventListener("abort", aborted, { once: true });
            if (signal.aborted) aborted();
            else start();
          }),
        undefined,
        signal,
      );
    try {
      await wait("loadeddata", () => {
        video.src = backend.connection.assetUrl(chosen.asset.digest);
      });
      // A supported audio track can load while the browser cannot decode the video track.
      if (video.videoWidth === 0 || video.videoHeight === 0)
        throw new Error("The video frame could not be read");
    } catch (error) {
      if (signal.aborted) throw error;
      video.removeAttribute("src");
      video.load();
      return {
        count: media.frames.length,
        width: media.width,
        height: media.height,
        frame: async (index) => {
          const response = await requestWithDeadline(
            (signal) =>
              fetchRequest(
                `${backend.connection.assetUrl(chosen.asset.digest)}/video?frame=${media.frames![index]!}`,
                { signal },
              ),
            undefined,
            signal,
          );
          if (!response.ok)
            throw new Error("The video frame could not be read");
          const image = await createImageBitmap(await response.blob());
          try {
            if (signal.aborted) return undefined;
            const scaleX = image.width / facts.width!,
              scaleY = image.height / facts.height!;
            return await createImageBitmap(
              image,
              Math.round(media.box.x * scaleX),
              Math.round(media.box.y * scaleY),
              Math.max(1, Math.round(media.box.width * scaleX)),
              Math.max(1, Math.round(media.box.height * scaleY)),
            );
          } finally {
            image.close();
          }
        },
      };
    }
    return {
      count: media.frames.length,
      width: media.width,
      height: media.height,
      frame: async (index) => {
        if (signal.aborted) return undefined;
        // Seek inside the frame, not on a rounded container timestamp boundary.
        const time = (media.frames![index]! + 0.5) / facts.fps!;
        if (Math.abs(video.currentTime - time) > 1e-7)
          await wait("seeked", () => {
            video.currentTime = time;
          });
        if (signal.aborted) return undefined;
        return createImageBitmap(
          video,
          media.box.x,
          media.box.y,
          media.box.width,
          media.box.height,
        );
      },
    };
  }
  if (input?.kind !== "producer") return undefined;
  const { values, query, current } = input;
  const peek = await values.peek(query, { signal });
  if (!current() || !peek.available || peek.descriptor.typeId !== "VIDEO")
    return undefined;
  const facts = videoTiming(peek.descriptor.meta);
  const info = peek.renditions.find(
    (entry) => entry.kind === "frame" && entry.mime === "image/png",
  );
  if (!facts.width || !facts.height || !info) return undefined;
  const media = applyMediaEdits(
    { ...facts, width: facts.width, height: facts.height },
    [at.edit],
  );
  if (typeof media === "string") return media;
  if (!media.frames?.length) return undefined;
  return {
    count: media.frames.length,
    width: media.width,
    height: media.height,
    frame: async (index) => {
      const result = await values.rendition(query, info.kind, {
        signal,
        descriptor: peek.descriptor,
        frame: media.frames![index]!,
        ...(info.version === undefined
          ? {}
          : { rendererVersion: info.version }),
      });
      if (
        !current() ||
        !result.available ||
        result.mime !== info.mime ||
        result.fingerprint !== peek.descriptor.fingerprint
      )
        return undefined;
      return createImageBitmap(new Blob([result.bytes], { type: result.mime }));
    },
  };
}

export function VideoFramesSpace(props: {
  readonly picture: FramePicture | string | undefined;
  readonly measured?: (height: number) => void;
}) {
  const message = useAppMessage();
  const [index, setIndex] = createSignal(0);
  const [failed, setFailed] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  let canvas!: HTMLCanvasElement;
  let request = 0;
  onCleanup(() => {
    request++;
  });
  createEffect(() => {
    props.picture;
    setIndex(0);
    setFailed(false);
  });
  createEffect(() => {
    const picture = props.picture,
      selected = index(),
      generation = ++request;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    if (!picture || typeof picture === "string") {
      setLoading(false);
      return;
    }
    setLoading(true);
    void picture
      .frame(selected)
      .then((image) => {
        if (generation !== request) {
          image?.close();
          return;
        }
        setLoading(false);
        setFailed(!image);
        if (!image) return;
        canvas.width = picture.width;
        canvas.height = picture.height;
        canvas
          .getContext("2d")
          ?.drawImage(image, 0, 0, canvas.width, canvas.height);
        image.close();
      })
      .catch(() => {
        if (generation === request) {
          setFailed(true);
          setLoading(false);
        }
      });
  });
  return (
    <>
      <CanvasEditorPicture
        resizeLabel={message("inNodeEditor.pictureHeight")}
        loading={loading()}
        {...(typeof props.picture === "string"
          ? { message: props.picture }
          : !props.picture || failed()
            ? {
                message: message(
                  failed()
                    ? "inNodeFrames.unavailable"
                    : "inNodeEditor.notKnown",
                ),
              }
            : {})}
      >
        <canvas
          ref={canvas}
          class="node-video-frames"
          role="img"
          aria-label={message("inNodeFrames.picture")}
        />
      </CanvasEditorPicture>
      <CanvasEditorControls measured={props.measured}>
        <CanvasEditorLine>
          <CanvasEditorButtons
            buttons={[
              {
                label: message("inNodeFrames.previous"),
                icon: ChevronLeft,
                iconOnly: true,
                disabled:
                  loading() ||
                  !props.picture ||
                  typeof props.picture === "string" ||
                  index() === 0,
                onClick: () => setIndex(index() - 1),
              },
              {
                label: message("inNodeFrames.next"),
                icon: ChevronRight,
                iconOnly: true,
                disabled:
                  loading() ||
                  !props.picture ||
                  typeof props.picture === "string" ||
                  index() >= props.picture.count - 1,
                onClick: () => setIndex(index() + 1),
              },
            ]}
          />
          <CanvasEditorNote>
            {props.picture && typeof props.picture !== "string"
              ? `${index() + 1} / ${props.picture.count}`
              : "- / -"}
          </CanvasEditorNote>
          <CanvasEditorNote>
            {props.picture && typeof props.picture !== "string"
              ? `${props.picture.width} x ${props.picture.height}`
              : ""}
          </CanvasEditorNote>
        </CanvasEditorLine>
      </CanvasEditorControls>
    </>
  );
}
