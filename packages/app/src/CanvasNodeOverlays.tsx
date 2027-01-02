import { createEffect, createMemo, createSignal as createSolidSignal, on, onCleanup, Show, For, Switch, Match, type JSX } from "solid-js"
import { productGeometry } from '@dinkster/ui'
import { canvasPaintTokens, defaultTokens, presentedType, commandForScene, pictureCaptionControls, type Scene, type NodePreview, type NodeValueContent, type NodeValueRegion, type OccurrenceLinkIntention, type OccurrenceMutationPlanner } from "@dinkster/canvas"
import { VideoPreview } from "./VideoPreview.js"
import type { DinksterConnection } from "@dinkster/client"
import { videoInspectionOf, type VideoPlaybackState, type VideoPreferences } from "./video-preview.js"
import { AudioTransport } from "./AudioTransport.js"
import { PreviewDownload } from "./PreviewDownload.js"
import { copyText, CanvasRegionsPicture, ProductCopyButton, ProductDisclosure, ProductPanelMessage, ProductPath } from "@dinkster/ui"
import { documentResolver, effectiveOccurrenceTopology, subgraphDefIdOf, canonicalJson, isPortEndpoint, planOccurrenceLinkMutation, t, type CommandInvocation, type CommandOutcome, type Diagnostic, type EffectiveLink, type GraphDef, type Json, type WorkflowDocument } from "@dinkster/core"
import { ChevronLeft, ChevronRight, Download, ExternalLink, Images, Maximize2, Pause, Play, Rotate3d } from "lucide-solid"
import X from "lucide-solid/icons/x"
import type { Tab } from "./app-state.js"
import type { NodePreviewStrip } from "./node-previews.js"
import { ResultStrip } from './ExecutedImageViewer.js'
import { createPreviewMenu, menuKey, PlayerMenu, type PictureMenu, type ShowAsset } from './PreviewMenu.js'
import { MediaInfo } from './MediaInfo.js'
import { copyTextOf, regionMaskPicture } from "./value-preview.js"
import { ProductSlider } from "@dinkster/ui"
import { appDiagnostic, useAppMessage } from "./locale.js"
import { ProductButton } from "./ProductControls.js"
import { ProductNumberInput } from "@dinkster/ui"
import { overlayClipStyle, type CanvasBounds, type EditorWorldRect } from "./widget-editor-position.js"

export function NodeMediaWorld(props: {
  readonly rect: EditorWorldRect;
  readonly scale: number;
  /** CSS variables for what is drawn inside, such as the heading row's place. */
  readonly vars?: Readonly<Record<`--${string}`, string>>;
  readonly children: JSX.Element;
}) {
  return (
    <div
      class="node-media-world"
      use:productGeometry={{
        width: `${props.rect.width / props.scale}px`,
        height: `${props.rect.height / props.scale}px`,
        transform: `scale(${props.scale})`,
        ...props.vars,
      }}
    >
      {props.children}
    </div>
  );
}

/** An overlay clipped to the canvas, over a node's preview. */
export function NodeOverlayRoot(props: {
  readonly class: string;
  readonly ownerId?: string | undefined;
  readonly kind: { readonly media?: string; readonly value?: string };
  readonly rect: EditorWorldRect;
  readonly canvasBounds: CanvasBounds;
  readonly opacity?: number | undefined;
  /** Nodes drawn in front, whose boxes the overlay leaves uncovered. */
  readonly covers?: readonly EditorWorldRect[] | undefined;
  readonly children: JSX.Element;
}) {
  return (
    <div
      class={props.class}
      data-node-id={props.ownerId}
      data-media-kind={props.kind.media}
      data-value-kind={props.kind.value}
      use:productGeometry={{
        ...overlayClipStyle(props.rect, props.canvasBounds, props.covers),
        opacity: props.opacity ?? 1,
      }}
    >
      {props.children}
    </div>
  );
}

export function NodeMediaOverlay(props: {
  readonly showAsset?: ShowAsset | undefined;
  readonly connection?: DinksterConnection | undefined;
  readonly ownerId?: string;
  readonly offscreen?: boolean;
  readonly media: NodePreview & { readonly kind: "video" | "audio" };
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  readonly canvas: HTMLCanvasElement;
  readonly canvasBounds: CanvasBounds;
  readonly covers?: readonly EditorWorldRect[];
  readonly onActiveChange?: (active: boolean) => void;
  readonly videoPlayback?: VideoPlaybackState | undefined;
  readonly videoPreferences?: VideoPreferences | undefined;
  readonly onVideoPreferences?: (preferences: VideoPreferences) => void;
  /** Whether a video starts by itself, from Settings. */
  readonly autoplay?: boolean;
  /**
   * The open preview's "Preview" heading row sits just above `rect`. It shows
   * the video's size and frame rate or the sound's length. Hover or keyboard
   * focus reveals the actions.
   */
  readonly heading?:
    | {
        readonly state?: string | undefined;
        readonly count?: string | undefined;
      }
    | undefined;
  /** The pointer, in screen pixels, while it is over the canvas or a preview. */
  readonly pointer?: { readonly x: number; readonly y: number } | undefined;
  /** Opens the video or sound in the viewer, from Open in the heading. */
  readonly onOpen?: ((index: number) => void) | undefined;
  readonly onTab?: ((index: number) => void) | undefined;
  /** A list of videos shows a strip of them to choose from, as the Preview node shows a list. */
  readonly strip?: boolean;
}) {
  const message = useAppMessage();
  const caption = () =>
    props.heading === undefined ? 0 : defaultTokens.previewCaptionHeight;
  // The overlay spans the heading row and the player, in screen pixels.
  const area = (): EditorWorldRect => ({
    x: props.rect.x,
    y: props.rect.y - caption() * props.scale,
    width: props.rect.width,
    height: props.rect.height + caption() * props.scale,
  });
  const style = () => ({
    ...overlayClipStyle(area(), props.canvasBounds, props.covers),
    opacity: props.opacity ?? 1,
    "--node-output-caption-height": `${defaultTokens.previewCaptionHeight}px`,
  });
  const [videoFacts, setVideoFacts] = createSolidSignal<string>();
  const [length, setLength] = createSolidSignal(0);
  const [videoIndex, setVideoIndex] = createSolidSignal(0);
  const [videoDownload, setVideoDownload] =
    createSolidSignal<NonNullable<NodePreview["download"]>>();
  const [actionFocused, setActionFocused] = createSolidSignal(false);
  const [infoOpen, setInfoOpen] = createSolidSignal(false);
  const download = () =>
    props.media.kind === "video" ? videoDownload() : props.media.download;
  const [inspection, setInspection] = createSolidSignal<ReturnType<typeof videoInspectionOf>>()
  const file = () => download()?.file ?? props.media.file
  const videoName = () => {
    const count = inspection()?.count ?? 1
    const title = message('media.video')
    return file()?.name || (count > 1 ? message('media.position', { title, index: videoIndex() + 1, count }) : title)
  }
  const menu = createPreviewMenu(props.showAsset, () => {
    const index = videoIndex()
    return { open: props.onOpen && (() => props.onOpen!(index)), tab: props.onTab && (() => props.onTab!(index)) }
  })
  const facts = (): string | undefined => {
    if (props.media.kind === "audio")
      return length() > 0 || props.media.audio?.meta["duration"] === 0
        ? mediaClock(length())
        : undefined;
    // Preview names a list of videos as it names a list of pictures: "list of 2 videos, 128 x 120, 8 fps".
    const count =
      props.strip === true ? (videoInspectionOf(props.media)?.count ?? 1) : 1;
    const list =
      count > 1
        ? message("preview.value.listOf.video", {
            count,
            amount: String(count),
          })
        : undefined;
    return list === undefined
      ? videoFacts()
      : videoFacts() === undefined
        ? list
        : `${list}, ${videoFacts()}`;
  };
  const hovered = () => {
    const pointer = props.pointer;
    const rect = area();
    return (
      pointer !== undefined &&
      pointer.x >= rect.x &&
      pointer.x < rect.x + rect.width &&
      pointer.y >= rect.y &&
      pointer.y < rect.y + rect.height
    );
  };
  const actionsShown = () =>
    hovered() ||
    actionFocused() ||
    infoOpen() ||
    globalThis.matchMedia?.("(hover: hover)").matches !== true;
  const headingLeft = () =>
    pictureCaptionControls(
      defaultTokens.previewCaptionHeight,
      previewHeadingTextWidth("Preview", previewHeadingFonts().label),
      { download: false, open: false },
    ).start;
  const headingFacts = () =>
    [props.heading?.count, facts()].filter((text) => text !== undefined);
  const headingWidth = createMemo(() => props.rect.width / props.scale);
  const headingFit = createMemo(() =>
    pictureHeadingFit(
      1,
      0,
      download() !== undefined,
      props.onOpen !== undefined,
      actionsShown(),
      headingFacts(),
      undefined,
      headingWidth(),
      actionFocused(),
      false,
      props.heading?.state,
    ));
  const fittedFacts = () =>
    props.heading?.count === undefined
      ? headingFit().detail
      : headingFit().detail?.slice(props.heading.count.length + 1) || undefined;
  const forwardWheel = (event: WheelEvent): void => {
    event.preventDefault();
    props.canvas.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      }),
    );
  };
  return (
    <div
      class="node-media-overlay"
      onContextMenu={(event) => forwardNodeMenu(event, props.canvas)}
      data-node-id={props.ownerId}
      data-media-kind={props.media.kind}
      inert={props.offscreen}
      aria-hidden={props.offscreen || undefined}
      use:productGeometry={style()}
      onWheel={forwardWheel}
    >
      {menu.menu()}
      <PlayerMenu.Provider value={menu}>
      <NodeMediaWorld rect={area()} scale={props.scale}>
        <Show when={props.heading}>
          {(heading) => (
            <div
              class="node-output-heading"
              role="group"
              aria-label={message("mediaPlayer.heading")}
              data-actions-at-rest={actionsShown() ? undefined : ""}
              data-download-without-room={
                headingFit().hideDownload ? "" : undefined
              }
              data-open-without-room={headingFit().hideOpen ? "" : undefined}
              data-tooltip-label={[heading().state, ...headingFacts()]
                .filter(Boolean)
                .join(" ")}
              use:productGeometry={{
                left: `${headingLeft()}px`,
                height: `${caption()}px`,
              }}
              onFocusIn={(event) =>
                setActionFocused(
                  (event.target as Element).matches(":focus-visible"),
                )
              }
              onFocusOut={() => setActionFocused(false)}
            >
              <Show when={heading().state}>
                {(state) => (
                  <span class="node-output-heading-state">{state()}</span>
                )}
              </Show>
              <Show when={headingFit().detail !== undefined && heading().count}>
                {(count) => <span class="node-output-count">{count()}</span>}
              </Show>
              <Show when={fittedFacts()}>
                {(text) => (
                  <span
                    class="node-output-heading-detail"
                    data-testid="media-heading-facts"
                  >
                    {text()}
                  </span>
                )}
              </Show>
              <Show when={props.media.kind === 'audio'} fallback={<>
                <MediaInfo name={videoName()} mediaType={file()?.mediaType ?? download()?.mediaType ?? props.media.mime ?? 'video/'}
                  onOpenChange={setInfoOpen}
                  size={file()?.size} path={file()?.virtualPath} source={props.media.sourceSize}
                  dimensions={inspection()} duration={inspection()?.duration} fps={inspection()?.fps} digest={download()?.digest} />
                <menu.More />
              </>}>
              <Show when={download()}>
                {(target) => (
                  <PreviewDownload
                    class="node-output-heading-download"
                    download={target()}
                    label={message("appView.images.download")}
                    icon={Download}
                  />
                )}
              </Show>
              <Show when={props.onOpen}>
                {(open) => (
                  <ProductButton
                    icon={Maximize2}
                    size="compact"
                    type="button"
                    class="node-output-open"
                    data-tooltip-label={message("mediaPlayer.openSound")}
                    aria-label={message("mediaPlayer.openSound")}
                    onClick={() => open()(videoIndex())}
                  />
                )}
              </Show>
              </Show>
            </div>
          )}
        </Show>
        <div class="node-media-body">
          <Show
            when={props.media.kind === "video"}
            fallback={
              <AudioTransport
                media={props.media}
                row
                interactive
                decodeWaveform={props.media.audio === undefined}
                onDuration={setLength}
                onActiveChange={(active) => props.onActiveChange?.(active)}
              />
            }
          >
            <VideoPreview
              showAsset={props.showAsset}
              connection={props.connection}
              nodeMenu
              previewBounds={props.rect}
              media={props.media}
              playback={props.videoPlayback}
              preferences={props.videoPreferences}
              onPreferences={props.onVideoPreferences}
              autoplay={props.autoplay}
              onFacts={setVideoFacts}
              onInspectionChange={setInspection}
              onDownload={setVideoDownload}
              strip={props.strip}
              onIndexChange={setVideoIndex}
              onActiveChange={props.onActiveChange}
            />
          </Show>
        </div>
      </NodeMediaWorld>
      </PlayerMenu.Provider>
    </div>
  );
}

/** One json member: a branch opens and closes, a leaf shows its value. */
function JsonTreeNode(props: {
  readonly name: string;
  readonly value: unknown;
  readonly open?: boolean;
}) {
  const message = useAppMessage();
  const branch = () => props.value !== null && typeof props.value === "object";
  const entries = (): readonly (readonly [string, unknown])[] =>
    Array.isArray(props.value)
      ? props.value.map((item, index) => [String(index + 1), item] as const)
      : Object.entries(props.value as Record<string, unknown>);
  const leafText = (value: unknown): string =>
    typeof value === "string" ? JSON.stringify(value) : String(value);
  // A closed branch states what it holds: a count for an array, its first
  // two plain values for an object.
  const summary = (): string =>
    Array.isArray(props.value)
      ? message("preview.value.items", {
          count: props.value.length,
          amount: String(props.value.length),
        })
      : entries()
          .map(([, value]) => value)
          .filter((value) => value === null || typeof value !== "object")
          .slice(0, 2)
          .map(leafText)
          .join(", ");
  return (
    <Show
      when={branch()}
      fallback={
        <div class="node-value-json-leaf">
          <span class="node-value-json-key">{props.name}</span>
          <span class="node-value-json-value">{leafText(props.value)}</span>
        </div>
      }
    >
      <ProductDisclosure
        surface="node-value-json"
        open={props.open === true}
        title={
          <>
            <span class="node-value-json-key">{props.name}</span>
            <span class="node-value-json-value">{summary()}</span>
          </>
        }
      >
        <For each={entries()}>
          {([name, value]) => <JsonTreeNode name={name} value={value} />}
        </For>
      </ProductDisclosure>
    </Show>
  );
}

/**
 * A value drawn by its kind in the preview area: selectable text, numbers, a
 * json tree, the facts of a kind with no picture, or a short message. Its
 * facts line sits on the "Preview" heading row, with "Copy as text" at its
 * right end for text and json.
 */
export function NodeValueOverlay(props: {
  readonly ownerId?: string;
  readonly content: NodeValueContent;
  readonly caption?: string | undefined;
  readonly state?: string | undefined;
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  readonly canvasBounds: CanvasBounds;
  readonly covers?: readonly EditorWorldRect[];
}) {
  const message = useAppMessage();
  const caption = defaultTokens.previewCaptionHeight;
  const area = (): EditorWorldRect => ({
    x: props.rect.x,
    y: props.rect.y - caption * props.scale,
    width: props.rect.width,
    height: props.rect.height + caption * props.scale,
  });
  const headingLeft = () =>
    pictureCaptionControls(
      caption,
      previewHeadingTextWidth("Preview", previewHeadingFonts().label),
      { download: false, open: false },
    ).start;
  const copy = () => copyTextOf(props.content);
  const content = () => props.content;
  return (
    <NodeOverlayRoot
      class="node-media-overlay node-value-overlay"
      ownerId={props.ownerId}
      kind={{ value: props.content.kind }}
      rect={area()}
      canvasBounds={props.canvasBounds}
      opacity={props.opacity}
      covers={props.covers}
    >
      <NodeMediaWorld
        rect={area()}
        scale={props.scale}
        vars={{
          "--node-output-caption-height": `${caption}px`,
          "--node-value-heading-left": `${headingLeft()}px`,
        }}
      >
        <div
          class="node-output-heading"
          role="group"
          aria-label={message("mediaPlayer.heading")}
        >
          <Show when={props.state}>
            {(state) => (
              <span class="node-output-heading-state">{state()}</span>
            )}
          </Show>
          <Show when={props.caption}>
            {(text) => (
              <span
                class="node-output-heading-detail"
                data-testid="value-heading-facts"
              >
                {text()}
              </span>
            )}
          </Show>
          <Show when={copy()}>
            {(text) => (
              <ProductCopyButton
                iconOnly
                label={message("preview.value.copy")}
                copy={() => copyText(text())}
              />
            )}
          </Show>
        </div>
        <div class="node-media-body node-value-body">
          <Switch>
            <Match
              when={
                content().kind === "text" &&
                (content() as Extract<NodeValueContent, { kind: "text" }>)
              }
            >
              {(text) => (
                <div class="node-value-text" data-testid="value-text">
                  {text().text}
                </div>
              )}
            </Match>
            <Match
              when={
                content().kind === "lines" &&
                (content() as Extract<NodeValueContent, { kind: "lines" }>)
              }
            >
              {(lines) => (
                <div class="node-value-lines" data-testid="value-lines">
                  <For each={lines().lines}>{(line) => <div>{line}</div>}</For>
                </div>
              )}
            </Match>
            <Match
              when={
                content().kind === "json" &&
                (content() as Extract<NodeValueContent, { kind: "json" }>)
              }
            >
              {(json) => (
                <div class="node-value-json" data-testid="value-json">
                  <Show
                    when={
                      json().json !== null && typeof json().json === "object"
                    }
                    fallback={<JsonTreeNode name="" value={json().json} />}
                  >
                    <For
                      each={
                        Array.isArray(json().json)
                          ? (json().json as unknown[]).map(
                              (item, index) =>
                                [String(index + 1), item] as const,
                            )
                          : Object.entries(
                              json().json as Record<string, unknown>,
                            )
                      }
                    >
                      {([name, value]) => (
                        <JsonTreeNode name={name} value={value} open />
                      )}
                    </For>
                  </Show>
                </div>
              )}
            </Match>
            <Match
              when={
                content().kind === "facts" &&
                (content() as Extract<NodeValueContent, { kind: "facts" }>)
              }
            >
              {(facts) => (
                <div class="node-value-facts" data-testid="value-facts">
                  <For each={facts().rows}>
                    {([label, value]) => (
                      <div class="node-value-fact">
                        <span class="node-value-fact-label">{label}</span>
                        <span>{value}</span>
                      </div>
                    )}
                  </For>
                  <div class="node-value-message">{facts().message}</div>
                </div>
              )}
            </Match>
            <Match
              when={
                (content().kind === "regions" || content().kind === "points") &&
                (content() as Extract<
                  NodeValueContent,
                  { kind: "regions" | "points" }
                >)
              }
            >
              {(drawn) => <NodeRegionsValue content={drawn()} />}
            </Match>
            <Match
              when={
                content().kind === "message" &&
                (content() as Extract<NodeValueContent, { kind: "message" }>)
              }
            >
              {(note) => (
                <Show
                  when={note().empty}
                  fallback={
                    <div class="node-value-message" data-testid="value-message">
                      {note().message}
                    </div>
                  }
                >
                  <ProductPanelMessage
                    tone="empty"
                    message={note().message}
                    testId="value-message"
                  />
                </Show>
              )}
            </Match>
          </Switch>
        </div>
      </NodeMediaWorld>
    </NodeOverlayRoot>
  );
}

/** The fastest a batch of pictures plays in Preview, in frames per second. */
const FRAME_RATE_MAX = 240;
/** The width of `.node-output-frame-rate` in canvas.css. */
const FRAME_RATE_FIELD_WIDTH = 60;

/** Regions on their picture, one frame at a time, with one line per region under them. */
function NodeRegionsValue(props: {
  readonly content: Extract<NodeValueContent, { kind: "regions" | "points" }>;
}) {
  const message = useAppMessage();
  const [index, setIndex] = createSolidSignal(0);
  const shown = () =>
    props.content.frames[Math.min(index(), props.content.frames.length - 1)] ??
    [];
  const regions = () =>
    props.content.kind === "regions"
      ? (shown() as readonly NodeValueRegion[])
      : [];
  const points = () =>
    props.content.kind === "points"
      ? (shown() as readonly ({ x: number; y: number } | undefined)[])
      : undefined;
  const kindName = () =>
    props.content.kind === "regions" ? "REGION" : "POINTS";
  // Masks become pictures only for the frame shown, so a long clip stays cheap.
  const drawnRegions = createMemo(() =>
    regions().map((region) => {
      const mask =
        region.mask === undefined ? undefined : regionMaskPicture(region.mask);
      return {
        box: region.box,
        label: region.label,
        ...(mask === undefined ? {} : { mask }),
      };
    }),
  );
  const [background, setBackground] = createSolidSignal<string>();
  createEffect(() => {
    const picture = props.content.background;
    const frame = index();
    if (picture === undefined) {
      setBackground(undefined);
      return;
    }
    const controller = new AbortController();
    let url: string | undefined;
    void picture(frame, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) {
          if (next !== undefined) URL.revokeObjectURL(next);
          return;
        }
        url = next;
        setBackground(next);
      },
      () => undefined,
    );
    // The previous frame's picture stays until the next one arrives.
    onCleanup(() => {
      controller.abort();
      if (url !== undefined) queueMicrotask(() => URL.revokeObjectURL(url!));
    });
  });
  return (
    <div class="node-value-regions" data-testid="value-regions">
      <div class="node-value-regions-picture">
        <CanvasRegionsPicture
          frame={props.content.frame}
          regions={drawnRegions()}
          points={points()}
          background={background()}
          color={
            presentedType(defaultTokens, { kind: "concrete", name: kindName() })
              .color
          }
          label={message(
            props.content.kind === "regions"
              ? "preview.value.regionsPicture"
              : "preview.value.pointsPicture",
          )}
        />
      </div>
      <Show when={props.content.frames.length > 1}>
        <div class="node-value-regions-frames">
          <ProductSlider
            ariaLabel={message("preview.value.regionsFrame")}
            min={0}
            max={props.content.frames.length - 1}
            step={1}
            value={index()}
            onInput={setIndex}
          />
          <span class="node-value-regions-frame">{`${index() + 1} / ${props.content.frames.length}`}</span>
        </div>
      </Show>
      <Show when={regions().length > 0}>
        <div class="node-value-region-rows">
          <For each={regions()}>
            {(region, number) => (
              <div class="node-value-region-row">
                <span class="node-value-region-number">{number() + 1}</span>
                <Show when={region.label}>
                  {(label) => <span>{label()}</span>}
                </Show>
                <Show when={region.score !== undefined}>
                  <span class="node-value-region-fact">
                    {message("preview.value.score", {
                      score: String(region.score),
                    })}
                  </span>
                </Show>
                <For each={region.properties}>
                  {([name, value]) => (
                    <span class="node-value-region-fact">
                      {name}{" "}
                      {typeof value === "string" ? (
                        value
                      ) : (
                        <For each={value.colors}>
                          {(color) => (
                            <svg
                              class="node-value-swatch"
                              viewBox="0 0 10 10"
                              role="img"
                              aria-label={color}
                            >
                              <rect
                                width="10"
                                height="10"
                                rx="2"
                                fill={color}
                              />
                            </svg>
                          )}
                        </For>
                      )}
                    </span>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

const mediaClock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * Unfolded 3D views in nodes that run a live WebGL view at once. The browser
 * keeps few WebGL contexts (16 in Chromium), so the rest show a still picture.
 */
export const LIVE_MODEL_VIEWS = 8;
/** Space the frozen line keeps from the canvas controls beside it, in CSS pixels. */
export const FROZEN_LINE_CLEARANCE = 8;

/**
 * Orbit viewport for a model3d node preview. The canvas paints the poster;
 * this overlay owns download and orbit actions. Opening the viewer mounts
 * three.js lazily over the poster. Camera state stays local to the viewer.
 */
export function NodeModel3dOverlay(props: {
  readonly ownerId?: string;
  readonly media: NodePreview & {
    readonly kind: "model3d";
    readonly src: string;
  };
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  readonly canvasBounds: CanvasBounds;
  readonly covers?: readonly EditorWorldRect[];
  readonly onActiveChange?: (active: boolean) => void;
}) {
  const [active, setActive] = createSolidSignal(false);
  const message = useAppMessage();
  const [failed, setFailed] = createSolidSignal(false);
  let container: HTMLDivElement | undefined;
  let viewer: { dispose(): void } | undefined;
  let mountToken = 0;
  const source = createMemo(() => props.media.src);
  const close = (): void => {
    mountToken += 1;
    viewer?.dispose();
    viewer = undefined;
    setActive(false);
    props.onActiveChange?.(false);
  };
  const open = async (): Promise<void> => {
    if (active()) return;
    setFailed(false);
    setActive(true);
    props.onActiveChange?.(true);
    const token = ++mountToken;
    const src = props.media.src;
    try {
      const { mountModel3dViewer } = await import("./model3d-viewer.js");
      if (token !== mountToken || container === undefined) return;
      const handle = await mountModel3dViewer(
        container,
        src,
        props.media.mime,
        props.media.model3d,
      );
      if (token !== mountToken) {
        handle.dispose();
        return;
      }
      viewer = handle;
    } catch {
      if (token === mountToken) setFailed(true);
    }
  };
  // A page change or new execution swaps the source without remounting the
  // overlay; an open viewer would keep showing the old model.
  createEffect(on(source, () => close(), { defer: true }));
  onCleanup(() => {
    mountToken += 1;
    viewer?.dispose();
    viewer = undefined;
    queueMicrotask(() => props.onActiveChange?.(false));
  });
  return (
    <NodeOverlayRoot
      class="node-media-overlay"
      ownerId={props.ownerId}
      kind={{ media: "model3d" }}
      rect={props.rect}
      canvasBounds={props.canvasBounds}
      opacity={props.opacity}
      covers={props.covers}
    >
      <NodeMediaWorld rect={props.rect} scale={props.scale}>
        <Show
          when={active()}
          fallback={
            <div class="node-model3d-actions">
              <Show when={props.media.download}>
                {(download) => (
                  <PreviewDownload
                    class="node-output-download"
                    download={download()}
                    label={message("preview.download")}
                  />
                )}
              </Show>
              <ProductButton
                icon={Rotate3d}
                size="compact"
                type="button"
                class="node-model3d-open"
                aria-label={message("preview.openOrbit")}
                onClick={() => void open()}
              >
                {message("preview.orbit")}
              </ProductButton>
            </div>
          }
        >
          <div
            class="node-model3d-viewport"
            ref={(value) => {
              container = value;
            }}
          >
            <Show when={failed()}>
              <div class="node-media-failed">{message("preview.modelUnavailable")}</div>
            </Show>
            <ProductButton
              icon={X}
              size="compact"
              type="button"
              class="node-model3d-close"
              aria-label={message("preview.closeOrbit")}
              onClick={close}
            >
              {message("common.close")}
            </ProductButton>
            <Show when={props.media.download}>
              {(download) => (
                <PreviewDownload
                  class="node-output-download"
                  download={download()}
                  label={message("preview.download")}
                />
              )}
            </Show>
          </div>
        </Show>
      </NodeMediaWorld>
    </NodeOverlayRoot>
  );
}

function forwardOverlayWheel(
  event: WheelEvent,
  canvas: HTMLCanvasElement,
): void {
  event.preventDefault();
  canvas.dispatchEvent(
    new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    }),
  );
}

/** An HTML space drawn over a node on the canvas: clipped to the canvas, with its contents in world units. */
export function EditorSpaceOverlay(props: {
  readonly rect: EditorWorldRect;
  readonly canvas: HTMLCanvasElement;
  readonly canvasBounds: CanvasBounds;
  readonly covers?: readonly EditorWorldRect[];
  /** The contents' box in world units, relative to the overlay. */
  readonly world: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly scale: number;
  readonly class?: string;
  readonly worldClass?: "canvas-pending-drop-picture";
  readonly testId: string;
  readonly phase?: string;
  /** Drawn under the contents, filling the overlay. */
  readonly under?: JSX.Element;
  readonly children: JSX.Element;
}) {
  return (
    <div
      class={
        props.class === undefined
          ? "node-editor-space-overlay"
          : `node-editor-space-overlay ${props.class}`
      }
      data-testid={props.testId}
      data-phase={props.phase}
      use:productGeometry={overlayClipStyle(props.rect, props.canvasBounds, props.covers)}
      onWheel={(event) => forwardOverlayWheel(event, props.canvas)}
    >
      {props.under}
      <div
        class={
          props.worldClass === undefined
            ? "node-editor-space-world"
            : `node-editor-space-world ${props.worldClass}`
        }
        use:productGeometry={{
          left: `${props.world.x * props.scale}px`,
          top: `${props.world.y * props.scale}px`,
          width: `${props.world.width}px`,
          height: `${props.world.height}px`,
          transform: `scale(${props.scale})`,
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

/** Height of the strip of a list's items under its picture. */
export const PREVIEW_STRIP_HEIGHT = defaultTokens.previewCaptionHeight * 2;

function forwardNodeMenu(event: MouseEvent, canvas: HTMLCanvasElement) {
  if (event.defaultPrevented) return
  event.preventDefault()
  canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, button: 2 }))
}

export function NodeOutputPager(props: {
  readonly showAsset?: ShowAsset | undefined;
  readonly picture?: NodePreview | undefined;
  readonly registerMenu?: (open: PictureMenu) => () => void;
  readonly title: string;
  readonly index: number;
  readonly count: number;
  readonly outputKey?: string;
  readonly mediaKind?: "image" | "video" | "audio" | "model3d";
  readonly refusal?: string | undefined;
  readonly download?: NonNullable<NodePreview["download"]> | undefined;
  readonly savedPaths?: readonly string[] | undefined;
  /** A list's items under the picture, to jump to one. */
  readonly strip?: NodePreviewStrip | undefined;
  readonly onPick?: ((index: number) => void) | undefined;
  /** A batch of pictures plays in order at this many frames per second, looping. */
  readonly play?:
    | {
        readonly frameRate: number;
        readonly onFrameRate?: (rate: number) => void;
      }
    | undefined;
  readonly onReveal?: (() => void) | undefined;
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  /**
   * A picture's controls sit in the "Preview" heading row at the top of
   * `rect`, which spans the whole preview, with this text beside them.
   */
  readonly heading?:
    | {
        readonly state?: string | undefined;
        readonly size?: string | undefined;
        readonly color?: string | undefined;
      }
    | undefined;
  readonly covers?: readonly EditorWorldRect[];
  /** The pointer is over `rect`, so a picture's heading draws Download and Open image. */
  readonly hovered?: boolean;
  readonly canvas: HTMLCanvasElement;
  readonly canvasBounds: CanvasBounds;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onOpen?: () => void;
  readonly onTab?: () => void;
  readonly onActiveChange?: (active: boolean) => void;
}) {
  const message = useAppMessage();
  const mediaKind = () => props.mediaKind ?? "image";
  const inHeading = () =>
    mediaKind() === "image" && props.refusal === undefined;
  const heading = () => props.heading ?? {};
  // Download and Open image are drawn while the pointer is over the preview or
  // one of them has keyboard focus, and always where nothing can hover. At
  // rest they stay focusable but take no room, so the size fits beside the count.
  const [actionFocused, setActionFocused] = createSolidSignal<
    "download" | "open" | undefined
  >(undefined);
  const [infoOpen, setInfoOpen] = createSolidSignal(false);
  const actionsShown = () =>
    props.hovered === true ||
    actionFocused() !== undefined ||
    infoOpen() ||
    globalThis.matchMedia?.("(hover: hover)").matches !== true;
  const headingWidth = createMemo(() => props.rect.width / props.scale);
  const fit = createMemo(() =>
    pictureHeadingFit(
      props.count,
      props.index,
      props.download !== undefined,
      props.onOpen !== undefined,
      actionsShown(),
      [heading().size],
      heading().color,
      headingWidth(),
      actionFocused() === "download",
      props.count > 1 && (props.play !== undefined || props.strip !== undefined),
      heading().state,
      props.play !== undefined,
    ));
  const savedPaths = () => props.savedPaths ?? [];
  const filename = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
  const style = () => ({
    ...overlayClipStyle(props.rect, props.canvasBounds, props.covers),
    opacity: props.opacity ?? 1,
    "--node-output-caption-inset": `${canvasPaintTokens.preview.caption.padLeft}px`,
    "--node-output-caption-height": `${defaultTokens.previewCaptionHeight}px`,
    "--node-output-strip-height": `${PREVIEW_STRIP_HEIGHT}px`,
  });
  let root!: HTMLDivElement;
  const [playing, setPlaying] = createSolidSignal(false);
  const [speed, setSpeed] = createSolidSignal(12);
  const frameRate = createMemo(() => props.count > 1 ? props.play?.frameRate ?? (props.strip ? speed() : undefined) : undefined);
  const selection = () => ({ open: props.onOpen, tab: props.onTab, download: props.picture?.download ?? props.download,
    rate: frameRate(), change: props.play ? props.play.onFrameRate : setSpeed })
  const context = createPreviewMenu(props.showAsset, selection);
  createEffect(on(() => props.picture?.src, context.reset))
  const open: PictureMenu = (x, y, picture) => {
    if (!picture.image || !picture.download || !picture.src) return;
    setPlaying(false);
    context.open({ x, y, focus: root.contains(document.activeElement) ? document.activeElement as HTMLElement : root,
      ...selection(), download: picture.download });
  };
  if (props.registerMenu) onCleanup(props.registerMenu(open));
  createEffect(() => {
    const rate = frameRate();
    if (rate === undefined) { setPlaying(false); return; }
    if (!playing()) return;
    const timer = setInterval(() => {
      // Authored frame rates follow the workflow clock. Saved stills wait for each decode.
      if (props.play || props.picture?.status !== 'loading') props.onNext();
    }, 1000 / rate);
    onCleanup(() => clearInterval(timer));
  });
  // Stepping by hand stops playback.
  const step = (action: () => void): void => {
    setPlaying(false);
    page(action);
  };
  const page = (action: () => void): void => {
    const focusedLabel = root.contains(document.activeElement)
      ? document.activeElement?.getAttribute("aria-label")
      : undefined;
    action();
    if (focusedLabel === undefined || props.outputKey === undefined) return;
    queueMicrotask(() => {
      const replacement = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="node-output-pager"]',
        ),
      ].find((element) => element.dataset["outputKey"] === props.outputKey);
      const nextControl = [
        ...(replacement?.querySelectorAll<HTMLButtonElement>("button") ?? []),
      ].find((button) => button.getAttribute("aria-label") === focusedLabel);
      nextControl?.focus();
    });
  };
  onCleanup(() => {
    const focusedLabel = root.contains(document.activeElement)
      ? document.activeElement?.getAttribute("aria-label")
      : undefined;
    queueMicrotask(() => {
      const replacement =
        props.outputKey === undefined
          ? undefined
          : [
              ...document.querySelectorAll<HTMLElement>(
                '[data-testid="node-output-pager"]',
              ),
            ].find(
              (element) => element.dataset["outputKey"] === props.outputKey,
            );
      if (replacement !== undefined) {
        if (focusedLabel !== undefined) {
          [...replacement.querySelectorAll<HTMLButtonElement>("button")]
            .find(
              (button) => button.getAttribute("aria-label") === focusedLabel,
            )
            ?.focus();
        }
        return;
      }
      props.onActiveChange?.(false);
    });
  });
  return (
    <div
      ref={root}
      class="node-output-pager"
      tabindex={inHeading() ? 0 : undefined}
      aria-label={props.title}
      onContextMenu={(event) => forwardNodeMenu(event, props.canvas)}
      data-testid="node-output-pager"
      data-output-key={props.outputKey}
      data-media-kind={mediaKind()}
      data-heading={inHeading() ? "" : undefined}
      data-saved={savedPaths().length > 0 ? "" : undefined}
      use:productGeometry={style()}
      onWheel={(event) => forwardOverlayWheel(event, props.canvas)}
      onKeyDown={(event) => {
        if (menuKey(event) && props.picture && inHeading()) {
          event.preventDefault(); event.stopPropagation();
          const bounds = root.getBoundingClientRect();
          open(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, props.picture);
          return;
        }
        if (
          mediaKind() !== "image" ||
          (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "ArrowLeft") step(props.onPrevious);
        if (event.key === "ArrowRight") step(props.onNext);
      }}
      onFocusIn={() => props.onActiveChange?.(true)}
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          props.onActiveChange?.(false);
      }}
    >
      {context.menu()}
      <NodeMediaWorld rect={props.rect} scale={props.scale}>
        {/* A refused output is only its caption row, which paints the reason. */}
        <Show when={props.refusal}>
          {(reason) => (
            <span class="visually-hidden" role="alert">
              {reason()}
            </span>
          )}
        </Show>
        <Show when={inHeading()}>
          <div
            class="node-output-heading"
            role="group"
            aria-label={message("preview.execution.image", { title: props.title })}
            data-tooltip-label={[
              heading().state,
              props.count > 1 ? `${props.index + 1}/${props.count}` : undefined,
              heading().size,
              heading().color,
            ]
              .filter(Boolean)
              .join(" ")}
            data-actions-at-rest={actionsShown() ? undefined : ""}
            data-actions-after={fit().actionsAfter ? "" : undefined}
            data-download-without-room={fit().hideDownload ? "" : undefined}
            data-open-without-room={fit().hideOpen ? "" : undefined}
            data-rate-without-room={fit().hideRate ? "" : undefined}
            data-count-without-room={fit().hideCount ? "" : undefined}
            data-arrows-without-room={fit().hideArrows ? "" : undefined}
            use:productGeometry={{
              left: `${fit().left}px`,
              right: `${fit().padRight}px`,
              height: `${defaultTokens.previewCaptionHeight}px`,
            }}
            onFocusIn={(event) => {
              const target = event.target as Element;
              setActionFocused(
                !target.matches(":focus-visible")
                  ? undefined
                  : target.matches("[aria-haspopup='dialog']")
                    ? "download"
                    : target.matches("[aria-haspopup='menu']")
                      ? "open"
                      : undefined,
              );
            }}
            onFocusOut={() => setActionFocused(undefined)}
          >
            <Show when={heading().state}>
              {(state) => (
                <span class="node-output-heading-state">{state()}</span>
              )}
            </Show>
            <Show when={props.onOpen || props.download || props.picture?.download}>
              <MediaInfo name={props.picture?.file?.name || selection().download?.name || message('media.image')} mediaType={props.picture?.file?.mediaType ?? props.picture?.mime ?? 'image/png'}
                onOpenChange={setInfoOpen}
                size={props.picture?.file?.size} source={props.picture?.sourceSize}
                dimensions={props.picture} digest={selection().download?.digest} path={props.picture?.file?.virtualPath ?? savedPaths()[props.index]} />
              <context.More />
            </Show>
            <Show when={frameRate()}>
              {(rate) => (
                <ProductButton
                  icon={playing() ? Pause : Play}
                  size="compact"
                  type="button"
                  aria-label={message(
                    playing() ? "preview.value.pause" : "preview.value.play",
                  )}
                  data-tooltip-label={message(
                    playing() ? "preview.value.pause" : "preview.value.play",
                  )}
                  onClick={() => {
                    if (rate() > 0) setPlaying(!playing());
                  }}
                />
              )}
            </Show>
            <Show when={props.count > 1}>
              <ProductButton
                icon={ChevronLeft}
                size="compact"
                type="button"
                class="node-output-page-previous"
                aria-label={message("preview.previous.image", { title: props.title })}
                onClick={() => step(props.onPrevious)}
              />
              <span
                class="node-output-count"
                aria-live="polite"
                aria-label={message("preview.imageAt", { index: props.index + 1, count: props.count, title: props.title })}
              >
                {props.index + 1}/{props.count}
              </span>
              <ProductButton
                icon={ChevronRight}
                size="compact"
                type="button"
                class="node-output-page-next"
                aria-label={message("preview.next.image", { title: props.title })}
                onClick={() => step(props.onNext)}
              />
            </Show>
            <Show when={props.count > 1 && props.play}>
              {(play) => (
                <ProductNumberInput
                  ref={(element) =>
                    element.classList.add("node-output-frame-rate")
                  }
                  value={play().frameRate}
                  min={1}
                  max={FRAME_RATE_MAX}
                  unit="fps"
                  inputMode="decimal"
                  ariaLabel={message("preview.value.frameRate")}
                  disabled={play().onFrameRate === undefined}
                  onCommit={(raw) => {
                    const rate = Number(raw);
                    if (
                      Number.isFinite(rate) &&
                      rate > 0 &&
                      rate <= FRAME_RATE_MAX
                    )
                      play().onFrameRate?.(rate);
                  }}
                />
              )}
            </Show>
            <Show when={fit().detail}>
              {(detail) => (
                <span class="node-output-heading-detail">{detail()}</span>
              )}
            </Show>
          </div>
        </Show>
        <Show when={props.refusal === undefined && !inHeading()}>
          <div
            class="node-output-pager-controls"
            role="group"
            aria-label={message(`preview.execution.${mediaKind()}`, { title: props.title })}
          >
            <Show when={props.count > 1}>
              <ProductButton
                icon={ChevronLeft}
                size="compact"
                type="button"
                class="node-output-page-previous"
                aria-label={message(`preview.previous.${mediaKind()}`, { title: props.title })}
                disabled={props.index <= 0}
                onClick={() => page(props.onPrevious)}
              />
              <span
                class="node-output-position node-output-label"
                aria-label={message(`preview.position.${mediaKind()}`, { index: props.index + 1, count: props.count, title: props.title })}
              >
                <span>
                  {props.index + 1}/{props.count}
                </span>
              </span>
              <ProductButton
                icon={ChevronRight}
                size="compact"
                type="button"
                class="node-output-page-next"
                aria-label={message(`preview.next.${mediaKind()}`, { title: props.title })}
                disabled={props.index >= props.count - 1}
                onClick={() => page(props.onNext)}
              />
            </Show>
            <Show when={props.onReveal}>
              <ProductButton
                icon={ExternalLink}
                size="compact"
                type="button"
                class="node-output-reveal"
                onClick={() => props.onReveal?.()}
              >
                {message("outputFile.showInFolder")}
              </ProductButton>
            </Show>
          </div>
        </Show>
        <Show when={props.refusal === undefined && props.strip}>
          {(strip) => (
            <div class="node-output-strip">
              <ResultStrip compact={strip().starts} count={props.count} shown={props.index}
                imageAt={strip().imageAt}
                onChoose={(index) => step(() => { if (index !== props.index) props.onPick?.(index) })}
              />
            </div>
          )}
        </Show>
        <Show when={props.refusal === undefined}>
          <Show when={savedPaths().length > 0}>
            <div
              class="node-output-path"
              data-tooltip-label={
                savedPaths().length > 1
                  ? savedPaths().map(filename).join("\n")
                  : undefined
              }
              data-tooltip-path=""
            >
              <Show
                when={savedPaths().length === 1}
                fallback={message("outputFile.savedCount", {
                  count: savedPaths().length,
                })}
              >
                <span>{message("outputFile.saved")}</span>
                <ProductPath
                  value={filename(savedPaths()[0]!)}
                  tooltip={savedPaths()[0]!}
                />
              </Show>
            </div>
          </Show>
        </Show>
      </NodeMediaWorld>
    </div>
  );
}

let previewHeadingContext: CanvasRenderingContext2D | null | undefined;
const previewHeadingFonts = () => ({
  label: `${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`,
  detail: `${Math.max(canvasPaintTokens.type.smallMinSize, defaultTokens.fontSize - canvasPaintTokens.type.smallReduction)}px ${defaultTokens.fontFamily}`,
});
const previewHeadingTextWidth = (text: string, font: string): number => {
  previewHeadingContext ??= document.createElement("canvas").getContext("2d");
  if (previewHeadingContext === null)
    return text.length * defaultTokens.fontSize * 0.6;
  previewHeadingContext.font = font;
  return previewHeadingContext.measureText(text).width;
};

/**
 * Where a picture's heading controls start, which size text fits in a heading
 * row `width` wide, and where Download and Open image go while `shown`. The
 * chevrons, count and size stay where they are at rest: the buttons go in
 * the free space to their left, or, when that is too small, the size is left
 * out and the buttons take its place, padded so the count does not move.
 * Buttons that still do not fit are left out as at rest, Download before
 * Open image unless Download has keyboard focus, so none is drawn cut off at
 * the heading's left edge.
 */
function pictureHeadingFit(
  count: number,
  index: number,
  download: boolean,
  open: boolean,
  shown: boolean,
  facts: readonly (string | undefined)[],
  color: string | undefined,
  width: number,
  downloadFocused = false,
  playable = false,
  state?: string,
  rateField = false,
): {
  readonly left: number;
  readonly detail: string | undefined;
  readonly actionsAfter: boolean;
  readonly padRight: number;
  readonly hideDownload: boolean;
  readonly hideOpen: boolean;
  readonly hideRate: boolean;
  readonly hideCount: boolean;
  readonly hideArrows: boolean;
} {
  const fonts = previewHeadingFonts();
  width -=
    state === undefined
      ? 0
      : previewHeadingTextWidth(state, fonts.detail) +
        canvasPaintTokens.preview.caption.controls.gap;
  const label = previewHeadingTextWidth("Preview", fonts.label);
  const countWidth =
    count > 1
      ? previewHeadingTextWidth(`${index + 1}/${count}`, fonts.detail)
      : undefined;
  const spacing = canvasPaintTokens.preview.caption.controls;
  const button = defaultTokens.previewCaptionHeight - spacing.buttonInset * 2;
  const hidden = { hideRate: false, hideCount: false, hideArrows: false };
  const controls = (actions: boolean) => {
    const measured = pictureCaptionControls(
      defaultTokens.previewCaptionHeight,
      label,
      { countWidth, download: actions && download, open: actions && open },
    );
    const items = [
      ...(playable ? [button] : []),
      ...(hidden.hideArrows || countWidth === undefined
        ? []
        : [button, button]),
      ...(hidden.hideCount || countWidth === undefined
        ? []
        : [countWidth + spacing.countPadding * 2]),
      ...(!rateField || hidden.hideRate ? [] : [FRAME_RATE_FIELD_WIDTH]),
      ...(actions && download ? [button] : []),
      ...(actions && open ? [button] : []),
    ];
    return {
      start: measured.start,
      width:
        items.reduce((sum, width) => sum + width, 0) +
        Math.max(0, items.length - 1) * spacing.gap +
        spacing.buttonInset,
    };
  };
  // Keep the fixed heading and Play; changing facts give way without widening the node.
  if (playable) {
    for (const part of ["hideRate", "hideCount", "hideArrows"] as const) {
      const rest = controls(false);
      if (rest.start + rest.width <= width) break;
      hidden[part] = true;
    }
  } else {
    for (const part of ["hideCount", "hideArrows"] as const) {
      const rest = controls(false);
      if (rest.start + rest.width <= width) break;
      hidden[part] = true;
    }
  }
  const rest = controls(false);
  const withActions = controls(true);
  const room =
    width - rest.start - rest.width - spacing.gap - spacing.detailMargin * 2;
  const full = [
    ...facts,
    color === undefined ? undefined : t('preview.color', { color }),
  ].filter((text) => text !== undefined);
  const fits = (space: number) => {
    const parts = [...full];
    while (
      parts.length > 0 &&
      previewHeadingTextWidth(parts.join(" "), fonts.detail) > space
    )
      parts.pop();
    return parts.join(" ") || undefined;
  };
  const detail = fits(room);
  const actions = withActions.width - rest.width;
  const all = { ...hidden, hideDownload: false, hideOpen: false };
  if (
    !shown ||
    actions === 0 ||
    (detail !== undefined && fits(room - actions) === detail)
  ) {
    return {
      left: rest.start,
      detail,
      actionsAfter: false,
      padRight: 0,
      ...all,
    };
  }
  // Without the size the buttons have the whole row left of the chevrons.
  const buttons = (download ? 1 : 0) + (open ? 1 : 0);
  const fitting = Math.max(
    0,
    Math.min(
      buttons,
      Math.floor((width - rest.start - rest.width) / (actions / buttons)),
    ),
  );
  // A focused button keeps its place, so keyboard focus is never on a hidden one.
  const dropOpenFirst = downloadFocused && download && open;
  const shownActions = {
    ...hidden,
    hideDownload:
      download && (dropOpenFirst ? fitting === 0 : fitting < buttons),
    hideOpen: open && (dropOpenFirst ? fitting < buttons : fitting === 0),
  };
  const kept = (actions / buttons) * fitting;
  if (detail === undefined)
    return {
      left: rest.start,
      detail,
      actionsAfter: false,
      padRight: 0,
      ...shownActions,
    };
  const sizeRoom =
    previewHeadingTextWidth(detail, fonts.detail) +
    spacing.detailMargin * 2 +
    spacing.gap;
  return {
    left: rest.start,
    detail: undefined,
    actionsAfter: true,
    padRight: Math.max(0, sizeRoom - kept),
    ...shownActions,
  };
}

export function visibleOutputPagerRect(
  rect: EditorWorldRect,
  canvas: CanvasBounds,
  scale = 1,
): EditorWorldRect | undefined {
  const left = Math.max(rect.x, canvas.left);
  const top = Math.max(rect.y, canvas.top);
  const right = Math.min(rect.x + rect.width, canvas.left + canvas.width);
  const bottom = Math.min(rect.y + rect.height, canvas.top + canvas.height);
  if (right - left < 150 * scale || bottom - top < 72 * scale) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Production occurrence mutation planner: the core trusted-plan pipeline
 * behind the canvas planner seam. Snapshot-backed planning keeps stale or
 * unresolvable intentions refusing by name instead of dispatching.
 */
export const coreOccurrencePlanner: OccurrenceMutationPlanner = {
  planOccurrenceLinkMutation,
};

export function occurrenceCompactionTarget(
  document: WorkflowDocument,
  link: EffectiveLink,
): { readonly graphId: string; readonly nodeId: string } | undefined {
  if (link.identity.kind === "parentLeg") {
    const delivery = link.identity.delivery;
    const graph = document.graphs[delivery.graph];
    const endpoint =
      delivery.kind === "link"
        ? graph?.links[delivery.linkId]?.to
        : delivery.to;
    if (!graph || !endpoint || !isPortEndpoint(endpoint)) return undefined;
    const node = graph.nodes[endpoint.node];
    return node?.dynamic !== undefined
      ? { graphId: graph.id, nodeId: node.id }
      : undefined;
  }
  const source = link.to.source;
  if (source.kind === "occurrence" && source.endpoint.kind === "boundary") {
    const endpoint = source.endpoint;
    let graph = document.graphs[document.root];
    for (const hop of endpoint.occurrence.instancePath) {
      const occurrence = graph?.nodes[hop];
      const bodyGraph = occurrence && subgraphDefIdOf(occurrence.type);
      graph = bodyGraph === undefined ? undefined : document.graphs[bodyGraph];
    }
    const node = graph?.nodes[endpoint.occurrence.node];
    return graph && node?.dynamic !== undefined
      ? { graphId: graph.id, nodeId: node.id }
      : undefined;
  }
  const endpoint = source.endpoint;
  if (!("node" in endpoint)) return undefined;
  const graphId =
    source.kind === "occurrence"
      ? link.to.graphId
      : "graphId" in link.identity
        ? link.identity.graphId
        : link.to.graphId;
  const node = document.graphs[graphId]?.nodes[endpoint.node];
  return node?.dynamic !== undefined ? { graphId, nodeId: node.id } : undefined;
}

function occurrenceMutationInvocation(args: {
  readonly document: WorkflowDocument;
  readonly resolver: Parameters<
    OccurrenceMutationPlanner["planOccurrenceLinkMutation"]
  >[1];
  readonly intention: OccurrenceLinkIntention;
  readonly invocation: CommandInvocation;
}): CommandInvocation {
  if (args.intention.kind !== "disconnect" && args.intention.kind !== "rewire")
    return args.invocation;
  const effective = effectiveOccurrenceTopology(
    args.document,
    args.resolver,
    args.intention.owner,
  );
  if (
    effective.diagnostics.some((diagnostic) => diagnostic.severity === "error")
  )
    return args.invocation;
  const identity = canonicalJson(args.intention.link);
  const link = [...effective.links, ...effective.projectedParentLinks].find(
    (candidate) => canonicalJson(candidate.identity) === identity,
  );
  const target = link && occurrenceCompactionTarget(args.document, link);
  if (target === undefined) return args.invocation;
  return {
    command: "batch",
    params: {
      invocations: [
        args.invocation,
        { command: "dynamic.compact", params: target },
      ],
    },
  } as CommandInvocation;
}

export async function dispatchOccurrenceIntention(args: {
  readonly document: WorkflowDocument;
  readonly resolver: Parameters<
    OccurrenceMutationPlanner["planOccurrenceLinkMutation"]
  >[1];
  readonly intention: OccurrenceLinkIntention;
  readonly planner: OccurrenceMutationPlanner | undefined;
  readonly scene?: Scene;
  readonly prepare?: Tab["store"]["prepareDispatch"];
  readonly dispatch: (
    invocation: CommandInvocation,
  ) => CommandOutcome | Promise<CommandOutcome>;
  readonly report: (diagnostics: readonly Diagnostic[]) => void;
}): Promise<CommandOutcome> {
  if (args.planner === undefined) {
    const diagnostics = [
      appDiagnostic(
        "error",
        "command",
        "occurrence.link.plannerUnavailable",
        "diagnostic.occurrencePlannerUnavailable",
      ),
    ];
    args.report(diagnostics);
    return { ok: false, diagnostics };
  }
  let document = args.document;
  let intention = args.intention;
  const before: CommandInvocation[] = [];
  let after: CommandInvocation[] = [];
  if (
    args.scene !== undefined &&
    args.prepare !== undefined &&
    intention.kind === "connect" &&
    intention.from.kind === "body" &&
    intention.to.kind === "body"
  ) {
    const endpoint = intention.to.endpoint;
    if (
      "node" in endpoint &&
      "port" in endpoint &&
      args.scene.nodes.some(
        (node) => node.id === endpoint.node && node.source !== undefined,
      )
    ) {
      const driver = args.scene.links.find(
        (link) =>
          link.drivesValue !== false &&
          link.to.kind === "port" &&
          link.to.node === endpoint.node &&
          link.to.port === endpoint.port &&
          link.effectiveIdentity?.kind === "occurrence",
      );
      const identity = driver?.effectiveIdentity;
      if (identity?.kind === "occurrence") {
        const topology = effectiveOccurrenceTopology(
          document,
          args.resolver,
          identity.owner,
        );
        const disconnect = args.planner.planOccurrenceLinkMutation(
          document,
          args.resolver,
          {
            kind: "disconnect",
            owner: identity.owner,
            bodyGraph: topology.bodyGraph.id,
            link: identity,
          },
        );
        if (!disconnect.ok) {
          args.report(disconnect.diagnostics);
          return { ok: false, diagnostics: disconnect.diagnostics };
        }
        before.push(disconnect.invocation);
      }
    }
    const routed = commandForScene(
      args.scene,
      {
        command: "link.connect",
        params: {
          graphId: intention.bodyGraph,
          from: intention.from.endpoint as unknown as Json,
          to: intention.to.endpoint as unknown as Json,
        },
      },
      document,
    );
    const commands =
      routed.command === "batch"
        ? ((routed.params as { invocations: unknown[] })
            .invocations as CommandInvocation[])
        : [routed];
    const index = commands.findIndex(
      (command) => command.command === "link.connect",
    );
    if (index !== -1) {
      before.push(...commands.slice(0, index));
      after = commands.slice(index + 1);
      if (before.length > 0) {
        // Plan against exposed wall ports, then publish the ports and local wire as one edit.
        const prepared = args.prepare({
          command: "batch",
          params: { invocations: before as unknown as Json[] },
        });
        if (!prepared.ok) {
          args.report(prepared.diagnostics);
          return prepared;
        }
        document = prepared.document;
      }
      const params = commands[index]!.params as { from: Json; to: Json };
      intention = {
        ...intention,
        from: {
          kind: "body",
          endpoint: params.from as unknown as typeof intention.from.endpoint,
        },
        to: {
          kind: "body",
          endpoint: params.to as unknown as typeof intention.to.endpoint,
        },
      };
    }
  }
  const resolver = documentResolver(document, args.resolver);
  const planned = args.planner.planOccurrenceLinkMutation(
    document,
    resolver,
    intention,
  );
  if (!planned.ok) {
    args.report(planned.diagnostics);
    return { ok: false, diagnostics: planned.diagnostics };
  }
  const invocation = occurrenceMutationInvocation({
    document,
    resolver,
    intention,
    invocation: planned.invocation,
  });
  return args.dispatch(
    before.length === 0 && after.length === 0
      ? invocation
      : {
          command: "batch",
          params: {
            invocations: [...before, invocation, ...after] as unknown as Json[],
          },
        },
  );
}

/** A Load node being added by a file drop, drawn where it will go until its file is added. */
export interface PendingDropNode {
  readonly tab: Tab;
  readonly graphId: string;
  readonly signal: AbortSignal;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Where the node's picture will be, relative to the node. */
  readonly status: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly progress: () => number | undefined;
  readonly stop: () => void;
  readonly paint: (canvas: HTMLCanvasElement, scale: number) => void;
}

/** The graph with each node's values as the scene's occurrence shows them. */
export function occurrenceValuesDef(
  def: GraphDef | undefined,
  scene: Scene,
): GraphDef | undefined {
  if (def === undefined) return undefined;
  let nodes: Record<string, GraphDef["nodes"][string]> | undefined;
  for (const sceneNode of scene.nodes) {
    const node = def.nodes[sceneNode.id];
    if (node === undefined || node.values === sceneNode.node.values) continue;
    nodes ??= { ...def.nodes };
    nodes[sceneNode.id] = { ...node, values: sceneNode.node.values };
  }
  return nodes === undefined
    ? def
    : { ...def, nodes: nodes as GraphDef["nodes"] };
}
