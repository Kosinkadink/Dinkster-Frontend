import {
  For,
  Show,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  type JSX,
} from "solid-js";
import { paintContainedImage } from "@dinkster/canvas";
import { ProductIconButton } from "./controls.js";
import { ProductImage } from "./image.js";
import Play from "lucide-solid/icons/play";
import Pause from "lucide-solid/icons/pause";

/** Transport stays on the picture rather than taking a row away from the timeline. */
export function CanvasMediaPlayback(props: {
  playing: boolean;
  disabled?: boolean;
  label: string;
  time: string;
  onClick: () => void;
}) {
  return (
    <>
      <ProductIconButton
        data-media-playback=""
        icon={props.playing ? Pause : Play}
        label={props.label}
        disabled={props.disabled}
        onClick={props.onClick}
      />
      <span class="dinkster-media-clock">{props.time}</span>
    </>
  );
}

export function CanvasMediaSummary(props: {
  incoming: string;
  kept: string;
  stacked?: boolean;
}) {
  return (
    <div
      class="dinkster-media-summary"
      data-stacked={props.stacked ? "true" : undefined}
    >
      <span>{props.incoming}</span>
      <Show when={props.kept}>
        <span>{props.kept}</span>
      </Show>
    </div>
  );
}

export interface CanvasCropBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Fit the editor's drawn box without changing the caller's stored numbers. */
export function fitCanvasEditorBox(
  box: CanvasCropBox,
  frame: { readonly width: number; readonly height: number },
): CanvasCropBox {
  const width = Math.max(1, Math.min(frame.width, box.width)),
    height = Math.max(1, Math.min(frame.height, box.height));
  return {
    x: Math.max(0, Math.min(frame.width - width, box.x)),
    y: Math.max(0, Math.min(frame.height - height, box.y)),
    width,
    height,
  };
}

/** A crop in fractions of the picture. Edges and corners resize; the inside moves. */
export function CanvasCropOverlay(props: {
  box: CanvasCropBox;
  disabled?: boolean;
  label: string;
  /** Without the shade, what lies outside the box is not dimmed. */
  shade?: boolean;
  /** The picture's size in pixels: with it, Shift keeps the box square. */
  square?: { readonly width: number; readonly height: number } | undefined;
  /** Resizing a square stops at the frame without changing its aspect ratio. */
  bounded?: boolean;
  onMove: (box: CanvasCropBox) => void;
  onEnd: (cancelled: boolean) => void;
}) {
  let svg!: SVGSVGElement;
  let drag:
    | { id: number; edge: string; x: number; y: number; box: CanvasCropBox }
    | undefined;
  const point = (event: PointerEvent) => {
    const rect = svg.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  };
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return;
    const at = point(event),
      box = drag.box,
      dx = at.x - drag.x,
      dy = at.y - drag.y;
    if (drag.edge === "move") {
      props.onMove({
        ...box,
        x: Math.max(0, Math.min(1 - box.width, box.x + dx)),
        y: Math.max(0, Math.min(1 - box.height, box.y + dy)),
      });
      return;
    }
    let left = box.x,
      top = box.y,
      right = left + box.width,
      bottom = top + box.height;
    if (drag.edge.includes("w"))
      left = Math.max(0, Math.min(right - 0.001, left + dx));
    if (drag.edge.includes("e"))
      right = Math.min(1, Math.max(left + 0.001, right + dx));
    if (drag.edge.includes("n"))
      top = Math.max(0, Math.min(bottom - 0.001, top + dy));
    if (drag.edge.includes("s"))
      bottom = Math.min(1, Math.max(top + 0.001, bottom + dy));
    const square = props.square;
    if (square && event.shiftKey) {
      // Shift keeps the box as wide as it is tall in the picture's pixels; the side held still stays put.
      let across =
        drag.edge.length === 2
          ? Math.max(
              (right - left) * square.width,
              (bottom - top) * square.height,
            )
          : drag.edge === "e" || drag.edge === "w"
            ? (right - left) * square.width
            : (bottom - top) * square.height;
      if (props.bounded) {
        const availableWidth = drag.edge.includes("w")
          ? right
          : drag.edge.includes("e")
            ? 1 - left
            : 2 * Math.min((left + right) / 2, 1 - (left + right) / 2);
        const availableHeight = drag.edge.includes("n")
          ? bottom
          : drag.edge.includes("s")
            ? 1 - top
            : 2 * Math.min((top + bottom) / 2, 1 - (top + bottom) / 2);
        across = Math.min(
          across,
          availableWidth * square.width,
          availableHeight * square.height,
        );
      }
      const wide = across / square.width,
        tall = across / square.height;
      if (drag.edge.includes("w")) left = right - wide;
      else if (drag.edge.includes("e")) right = left + wide;
      else {
        const middle = (left + right) / 2;
        left = middle - wide / 2;
        right = middle + wide / 2;
      }
      if (drag.edge.includes("n")) top = bottom - tall;
      else if (drag.edge.includes("s")) bottom = top + tall;
      else {
        const middle = (top + bottom) / 2;
        top = middle - tall / 2;
        bottom = middle + tall / 2;
      }
    }
    props.onMove({
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    });
  };
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    props.onEnd(event.type !== "pointerup");
  };
  // Drawn in the overlay's own layout pixels, so the handles stay square and
  // one size on any picture shape; the canvas zoom scales them with the node.
  const [size, setSize] = createSignal({ width: 1000, height: 1000 });
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0)
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    observer.observe(svg);
    onCleanup(() => observer.disconnect());
  });
  const x = () => props.box.x * size().width,
    y = () => props.box.y * size().height;
  const width = () => props.box.width * size().width,
    height = () => props.box.height * size().height;
  return (
    <svg
      ref={svg}
      viewBox={`0 0 ${size().width} ${size().height}`}
      preserveAspectRatio="none"
      class="dinkster-crop-overlay"
      role="img"
      aria-label={props.label}
      data-disabled={props.disabled ? "true" : undefined}
      onPointerDown={(event) => {
        if (props.disabled || event.button !== 0) return;
        const edge = (event.target as Element).getAttribute("data-edge");
        if (!edge) return;
        event.preventDefault();
        const at = point(event);
        drag = { id: event.pointerId, edge, ...at, box: { ...props.box } };
        svg.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <path
        class="dinkster-crop-shade"
        data-hidden={props.shade === false ? "true" : undefined}
        fill-rule="evenodd"
        d={`M0 0H${size().width}V${size().height}H0Z M${x()} ${y()}h${width()}v${height()}h${-width()}Z`}
      />
      <rect
        class="dinkster-crop-box"
        data-edge="move"
        x={x()}
        y={y()}
        width={width()}
        height={height()}
      />
      <For each={["n", "e", "s", "w", "nw", "ne", "sw", "se"]}>
        {(edge) => {
          const cx = () =>
            x() +
            (edge.includes("w")
              ? 0
              : edge.includes("e")
                ? width()
                : width() / 2);
          const cy = () =>
            y() +
            (edge.includes("n")
              ? 0
              : edge.includes("s")
                ? height()
                : height() / 2);
          return (
            <rect
              class="dinkster-crop-handle"
              data-edge={edge}
              x={cx() - 2.5}
              y={cy() - 2.5}
              width="5"
              height="5"
            />
          );
        }}
      </For>
    </svg>
  );
}

/** Clear space for the handles and the picture's resize bar, in layout px. */
export const CANVAS_EDITOR_INSET = 12;

/** The full incoming timeline; the ruler seeks and the kept interval moves as a unit. */
export function CanvasTrimStrip(props: {
  start: number;
  end: number;
  total: number;
  disabled?: boolean;
  label: string;
  minimumSpan?: number;
  secondSpan?: number;
  playhead?: number | undefined;
  thumbnails?: readonly string[] | undefined;
  startFixed?: boolean;
  endFixed?: boolean;
  startColor?: string | undefined;
  endColor?: string | undefined;
  startKnown?: boolean;
  endKnown?: boolean;
  format: (value: number) => string;
  onSeek?: ((value: number) => void) | undefined;
  onMove: (start: number, end: number, preview: number) => void;
  onEnd: (cancelled: boolean) => void;
}) {
  let svg!: SVGSVGElement;
  let rulerIn!: HTMLSpanElement;
  const [knob, setKnob] = createSignal<HTMLSpanElement>();
  const [width, setWidth] = createSignal(1000);
  createEffect(() => {
    rulerIn.style.left = `${props.total > 0 ? (props.start / props.total) * 100 : 0}%`;
    rulerIn.style.width = `${props.total > 0 ? ((props.end - props.start) / props.total) * 100 : 0}%`;
    const element = knob();
    if (element)
      element.style.left = `${props.total > 0 ? (props.playhead! / props.total) * 100 : 0}%`;
  });
  onMount(() => {
    // The layout width, not the on-screen one: the canvas zoom must not
    // change how many units a grip spans.
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry?.contentRect.width || 1000),
    );
    observer.observe(svg);
    onCleanup(() => observer.disconnect());
  });
  let drag:
    | { id: number; handle: string; x: number; start: number; end: number }
    | undefined;
  const gap = () => props.minimumSpan ?? 0.001;
  const clamp = (value: number, low: number, high: number) =>
    Math.max(low, Math.min(high, value));
  const snap = (value: number) => Math.round(value / gap()) * gap();
  const locked = (handle: string) =>
    props.disabled || (handle === "end" ? props.endFixed : props.startFixed);
  const change = (
    handle: string,
    value: number,
    from = props.start,
    to = props.end,
  ) => {
    if (handle === "move" || (handle === "start" && props.endFixed)) {
      const start = clamp(snap(value), 0, props.total - (to - from));
      props.onMove(start, start + to - from, start);
    } else if (handle === "end") {
      const end = clamp(snap(value), props.start + gap(), props.total);
      props.onMove(props.start, end, Math.max(props.start, end - gap()));
    } else {
      const start = clamp(snap(value), 0, props.end - gap());
      props.onMove(start, props.end, start);
    }
  };
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return;
    const rect = svg.getBoundingClientRect();
    const moving =
      drag.handle === "move" || (drag.handle === "start" && props.endFixed);
    change(
      drag.handle,
      moving
        ? drag.start + ((event.clientX - drag.x) / rect.width) * props.total
        : ((event.clientX - rect.left) / rect.width) * props.total,
      drag.start,
      drag.end,
    );
  };
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    props.onEnd(event.type !== "pointerup");
  };
  const position = (value: number) =>
    props.total > 0 ? (value / props.total) * width() : 0;
  const seek = (value: number) =>
    props.onSeek?.(
      clamp(snap(value), props.start, Math.max(props.start, props.end - gap())),
    );
  let seeking: number | undefined;
  const seekAt = (event: PointerEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    seek(((event.clientX - rect.left) / rect.width) * props.total);
  };
  return (
    <div class="dinkster-trim-strip">
      <div
        class="dinkster-trim-ruler"
        role="slider"
        tabindex={props.onSeek ? 0 : -1}
        aria-label={props.label}
        aria-valuemin={props.start}
        aria-valuemax={props.end}
        aria-valuenow={props.playhead ?? props.start}
        aria-valuetext={props.format(props.playhead ?? props.start)}
        aria-disabled={!props.onSeek}
        onPointerDown={(event) => {
          if (!props.onSeek || event.button !== 0) return;
          event.preventDefault();
          seeking = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          seekAt(event);
        }}
        onPointerMove={(event) => {
          if (seeking === event.pointerId) seekAt(event);
        }}
        onPointerUp={() => {
          seeking = undefined;
        }}
        onPointerCancel={() => {
          seeking = undefined;
        }}
        onKeyDown={(event) => {
          if (!props.onSeek || !["ArrowLeft", "ArrowRight"].includes(event.key))
            return;
          event.preventDefault();
          seek(
            (props.playhead ?? props.start) +
              (event.key === "ArrowLeft" ? -1 : 1) *
                (event.shiftKey ? (props.secondSpan ?? 1) : gap()),
          );
        }}
      >
        <span class="dinkster-trim-ruler-in" ref={rulerIn} />
        <Show when={props.playhead !== undefined}>
          <span class="dinkster-trim-knob" ref={setKnob} />
        </Show>
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${width()} 30`}
        preserveAspectRatio="none"
        role="group"
        aria-label={props.label}
        onPointerDown={(event) => {
          if (props.disabled || event.button !== 0) return;
          const handle = (event.target as Element).getAttribute("data-handle");
          if (!handle || locked(handle)) return;
          event.preventDefault();
          drag = {
            id: event.pointerId,
            handle,
            x: event.clientX,
            start: props.start,
            end: props.end,
          };
          svg.setPointerCapture(event.pointerId);
        }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onKeyDown={(event) => {
          const handle = (event.target as Element).getAttribute("data-handle");
          if (
            !handle ||
            locked(handle) ||
            !["ArrowLeft", "ArrowRight"].includes(event.key)
          )
            return;
          event.preventDefault();
          change(
            handle,
            (handle === "end" ? props.end : props.start) +
              (event.key === "ArrowLeft" ? -1 : 1) *
                (event.shiftKey ? (props.secondSpan ?? 1) : gap()),
          );
          props.onEnd(false);
        }}
      >
        <rect class="dinkster-trim-track" width={width()} height="30" />
        <For each={props.thumbnails}>
          {(src, index) => (
            <image
              href={src}
              x={(width() * index()) / props.thumbnails!.length}
              width={width() / props.thumbnails!.length}
              height="30"
              preserveAspectRatio="xMidYMid meet"
            />
          )}
        </For>
        <rect
          class="dinkster-trim-cut"
          width={position(props.start)}
          height="30"
        />
        <rect
          class="dinkster-trim-cut"
          x={position(props.end)}
          width={Math.max(0, width() - position(props.end))}
          height="30"
        />
        <Show when={props.startKnown !== false && props.endKnown !== false}>
          <rect
            class="dinkster-trim-kept"
            data-handle="move"
            tabindex={locked("move") ? -1 : 0}
            data-fixed={locked("move")}
            x={position(props.start)}
            width={position(props.end - props.start)}
            height="30"
          />
          <path
            class="dinkster-trim-outline"
            d={`M${position(props.start)} 1H${position(props.end)} M${position(props.start)} 29H${position(props.end)}`}
          />
        </Show>
        <Show when={props.playhead !== undefined}>
          <line
            class="dinkster-trim-playhead"
            x1={position(props.playhead!)}
            x2={position(props.playhead!)}
            y1="0"
            y2="30"
          />
        </Show>
        <For each={["start", "end"] as const}>
          {(handle) => (
            <Show
              when={
                handle === "start"
                  ? props.startKnown !== false
                  : props.endKnown !== false
              }
            >
              <rect
                class="dinkster-trim-handle"
                data-handle={handle}
                data-fixed={locked(handle)}
                tabindex={locked(handle) ? -1 : 0}
                role="slider"
                aria-label={`${props.label}: ${handle}`}
                aria-disabled={locked(handle)}
                aria-valuenow={props[handle]}
                fill={handle === "start" ? props.startColor : props.endColor}
                x={Math.max(
                  0,
                  Math.min(width() - 7, position(props[handle]) - 3),
                )}
                width="7"
                height="30"
              />
            </Show>
          )}
        </For>
      </svg>
    </div>
  );
}

/** Fits an owned image to an editor, leaving overlays in the same pixel space. */
export function CanvasMediaSurface(props: {
  image: CanvasImageSource | undefined;
  sourceBox: CanvasCropBox;
  frame?: number | undefined;
  checker?: boolean | undefined;
  inset?: number | undefined;
  children?: JSX.Element;
}) {
  let frame!: HTMLDivElement;
  const resize = () => {
    const parent = frame.parentElement;
    if (!parent) return;
    const ratio = props.sourceBox.width / props.sourceBox.height,
      inset = props.inset ?? 0;
    const width = Math.max(
      0,
      Math.min(
        parent.clientWidth - 2 * inset,
        (parent.clientHeight - 2 * inset) * ratio,
      ),
    );
    frame.style.width = `${width}px`;
    frame.style.height = `${width / ratio}px`;
    frame.style.top = `${inset}px`;
  };
  onMount(() => {
    const observer = new ResizeObserver(resize);
    if (frame.parentElement) observer.observe(frame.parentElement);
    resize();
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    props.sourceBox;
    props.inset;
    resize();
  });
  return (
    <div ref={frame} class="dinkster-media-picture">
      <ProductImage
        place="editor"
        src={undefined}
        image={props.image}
        sourceBox={props.sourceBox}
        frame={props.frame}
        checker={props.checker}
        alt=""
        fallback={null}
      />
      {props.children}
    </div>
  );
}

/** Draws only the upstream kept pixels and frames, without creating a new file. */
export function CanvasMediaPicture(props: {
  src: string;
  video: boolean;
  sourceBox: CanvasCropBox;
  fallbackSrc?: string | undefined;
  /** Use the player's pixels instead of creating a second playback element. */
  picture?:
    | (() =>
        | {
            readonly image: HTMLVideoElement | HTMLImageElement;
            readonly sourceBox: CanvasCropBox;
            readonly revision: number;
          }
        | undefined)
    | undefined;
  frames?: readonly number[] | undefined;
  sourceFps?: number | undefined;
  fps?: number | undefined;
  playing?: boolean;
  start?: number;
  end?: number;
  seek?: number | undefined;
  children?: JSX.Element;
  checker?: boolean;
  /** Layout px kept clear around the picture, so an overlay can draw past its edges. */
  inset?: number;
  onThumbnails?: (frames: readonly string[]) => void;
  onError?: () => void;
  onFrame?: (index: number) => void;
}) {
  let currentFrame = 0;
  const [media, setMedia] = createSignal<HTMLVideoElement | HTMLImageElement>();
  const [pictureFrame, setPictureFrame] = createSignal(0);
  const [playbackSrc, setPlaybackSrc] = createSignal(props.src);
  let retry: () => boolean = () => false;
  createEffect(() => {
    const source = props.src,
      fallback = props.video ? props.fallbackSrc : undefined;
    const controller = new AbortController();
    let url: string | undefined,
      requested = false;
    setPlaybackSrc(source);
    retry = () => {
      if (!fallback || requested) return false;
      requested = true;
      // @dinkster/ui has no dependency on @dinkster/client and reads media fallback URLs directly.
      void fetch(fallback, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("Video rendition unavailable");
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          // The rendition endpoint has no byte ranges; a local blob permits seeking.
          url = URL.createObjectURL(blob);
          setPlaybackSrc(url);
        })
        .catch(() => {
          if (!controller.signal.aborted) props.onError?.();
        });
      return true;
    };
    onCleanup(() => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    });
  });
  const draw = () => {
    const element = media();
    if (!element) return;
    if (
      element instanceof HTMLVideoElement
        ? element.readyState < 2
        : element.naturalWidth === 0
    )
      return;
    setPictureFrame((revision) => revision + 1);
  };
  createEffect(() => {
    if (props.picture !== undefined) return;
    const source = playbackSrc(),
      video = props.video;
    const element = video ? document.createElement("video") : new Image();
    setMedia(element);
    element.crossOrigin = "anonymous";
    const failed = () => {
      if (!retry()) props.onError?.();
    };
    let videoFrame: number | undefined;
    if (element instanceof HTMLVideoElement) {
      element.muted = true;
      element.preload = "auto";
      // A seek can finish before drawImage sees the decoded frame.
      const paint = () => {
        draw();
        videoFrame = element.requestVideoFrameCallback(paint);
      };
      videoFrame = element.requestVideoFrameCallback(paint);
      element.onloadeddata = () => {
        if (!element.videoWidth || !element.videoHeight) {
          failed();
          return;
        }
        element.currentTime =
          (props.frames?.[Math.floor(props.seek ?? props.start ?? 0)] ??
            props.seek ??
            props.start ??
            0) / (props.sourceFps ?? 1);
        draw();
      };
      element.onseeked = draw;
    } else element.onload = draw;
    element.onerror = failed;
    element.src = source;
    onCleanup(() => {
      if (element instanceof HTMLVideoElement) {
        if (videoFrame !== undefined)
          element.cancelVideoFrameCallback(videoFrame);
        element.onloadeddata = null;
        element.onseeked = null;
        element.pause();
        element.removeAttribute("src");
        element.load();
      }
      element.onload = null;
      element.onerror = null;
      setMedia(undefined);
    });
  });
  createEffect(() => {
    const src = playbackSrc(),
      frames = props.frames,
      box = props.sourceBox,
      rate = props.sourceFps ?? props.fps;
    const receive = props.onThumbnails;
    if (!props.video || !receive || !rate) return;
    const video = document.createElement("video"),
      thumb = document.createElement("canvas");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.preload = "auto";
    thumb.width = 80;
    thumb.height = 45;
    const images: string[] = [];
    let index = 0;
    const seek = () => {
      const count = frames?.length ?? Math.floor(video.duration * rate);
      const at = Math.min(count - 1, Math.floor(((index + 0.5) / 10) * count));
      video.currentTime = (frames?.[at] ?? at) / rate;
    };
    video.onloadeddata = seek;
    video.onseeked = () => {
      const context = thumb.getContext("2d")!;
      context.clearRect(0, 0, thumb.width, thumb.height);
      paintContainedImage(
        context,
        video,
        { x: 0, y: 0, width: thumb.width, height: thumb.height },
        box,
      );
      images.push(thumb.toDataURL("image/jpeg", 0.6));
      receive([...images]);
      if (++index < 10) seek();
    };
    video.src = src;
    onCleanup(() => {
      video.onloadeddata = null;
      video.onseeked = null;
      video.removeAttribute("src");
      video.load();
    });
  });
  createEffect(() => {
    props.sourceBox;
    props.frames;
    props.end;
    currentFrame = props.start ?? 0;
    props.onFrame?.(currentFrame);
    const element = media();
    if (element instanceof HTMLVideoElement && element.readyState >= 2)
      element.currentTime =
        (props.frames?.[Math.floor(currentFrame)] ?? currentFrame) /
        (props.sourceFps ?? 1);
    draw();
  });
  createEffect(() => {
    const at = props.seek,
      element = media();
    if (at === undefined) return;
    currentFrame = at;
    if (element instanceof HTMLVideoElement && element.readyState >= 2)
      element.currentTime =
        (props.frames?.[Math.floor(at)] ?? at) / (props.sourceFps ?? 1);
    props.onFrame?.(at);
  });
  createEffect(() => {
    const element = media();
    if (!props.playing || !(element instanceof HTMLVideoElement)) return;
    const lower = props.start ?? 0,
      end =
        props.end ??
        props.frames?.length ??
        Math.floor(element.duration * (props.sourceFps ?? 1));
    const start =
      currentFrame >= lower && currentFrame < end ? currentFrame : lower;
    const began = performance.now(),
      rate = props.fps ?? props.sourceFps ?? 1;
    let animation = 0,
      previous = -1;
    const tick = (now: number) => {
      if (end <= lower) return;
      const index =
        lower +
        Math.floor(
          (start - lower + ((now - began) * rate) / 1000) % (end - lower),
        );
      if (index !== previous && !element.seeking) {
        previous = index;
        currentFrame = index;
        props.onFrame?.(index);
        element.currentTime =
          (props.frames?.[index] ?? index) / (props.sourceFps ?? rate);
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    onCleanup(() => cancelAnimationFrame(animation));
  });
  return (
    <CanvasMediaSurface
      image={props.picture?.()?.image ?? media()}
      sourceBox={props.picture?.()?.sourceBox ?? props.sourceBox}
      frame={props.picture?.()?.revision ?? pictureFrame()}
      checker={props.checker}
      inset={props.inset}
    >
      {props.children}
    </CanvasMediaSurface>
  );
}
