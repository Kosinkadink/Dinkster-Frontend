import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  type Accessor,
  type JSX,
} from "solid-js";
import ArrowRight from "lucide-solid/icons/arrow-right";
import Circle from "lucide-solid/icons/circle";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Images from "lucide-solid/icons/images";
import MousePointer2 from "lucide-solid/icons/mouse-pointer-2";
import Pause from "lucide-solid/icons/pause";
import Play from "lucide-solid/icons/play";
import Plus from "lucide-solid/icons/plus";
import Redo2 from "lucide-solid/icons/redo-2";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import SquareDashed from "lucide-solid/icons/square-dashed";
import Square from "lucide-solid/icons/square";
import Trash2 from "lucide-solid/icons/trash-2";
import Type from "lucide-solid/icons/type";
import Undo2 from "lucide-solid/icons/undo-2";
import CopyCheck from "lucide-solid/icons/copy-check";
import Columns2 from "lucide-solid/icons/columns-2";
import Workflow from "lucide-solid/icons/workflow";
import {
  BOARD_MIN_SIDE,
  boardDropSection,
  boardPaintOrder,
  semanticDesignTokens,
  sectionMembers,
  type BoardAsset,
  type BoardCardItem,
  type BoardItem,
  type BoardMediaItem,
  type BoardRect,
  type BoardSession,
} from "@dinkster/core";
import { placeFloatingSurface } from "@dinkster/core/floating-surface";
import {
  clampScale,
  touchNavViewport,
  wheelNavigationViewport,
  type Viewport,
  type WheelNavigationMode,
} from "@dinkster/canvas";
import {
  ProductButton,
  ProductIcon,
  ProductIconButton,
  ProductTextArea,
  ProductTextInput,
} from "./controls.js";
import { ProductAudioWaveform } from "./audio-waveform.js";
import { useFieldFocus } from "./field-focus.js";
import { formatMediaClock } from "./media-clock.js";
import { ProductMenu, type ProductMenuItem } from "./menu.js";
import { ProductCanvasHint, ProductProgress } from "./messages.js";
import { BlueprintIcon } from "./search.js";
import { ProductImage } from "./image.js";
import { ProductScrollbar } from "./scroll.js";
import Users from "lucide-solid/icons/users";

const boardKindIcons = { media: Images, workflow: Workflow, note: Type };

export function ProductBoardPresence(props: {
  readonly people: readonly {
    readonly id: string;
    readonly name: string;
    readonly initial?: string;
  }[];
  readonly summary: string;
  readonly followLabel: string;
  readonly onFollow?: ((id: string) => void) | undefined;
}) {
  const avatar = (person: {
    readonly name: string;
    readonly initial?: string;
  }) => (
    <span
      class="dinkster-avatar"
      data-initial={person.initial ?? person.name.slice(0, 1).toUpperCase()}
      aria-hidden="true"
    />
  );
  return (
    <Show when={props.people[0]}>
      {(first) => (
        <div
          class="dinkster-board-presence"
          onPointerDown={(event) => event.stopPropagation()}
          onDblClick={(event) => event.stopPropagation()}
        >
          {avatar(first())}
          <span
            class="dinkster-board-presence-summary"
            data-tooltip-label={props.summary}
            data-tooltip-visible-label
          >
            {props.summary}
          </span>
          <Show when={props.onFollow}>
            <Show
              when={props.people.length > 1}
              fallback={
                <ProductButton
                  density="panel"
                  icon={Users}
                  onClick={() => props.onFollow?.(first().id)}
                >
                  {props.followLabel}
                </ProductButton>
              }
            >
              <ProductMenu
                label={props.followLabel}
                density="panel"
                icon={Users}
                items={props.people.map((person) => ({
                  label: person.name,
                  labelContent: (
                    <span class="dinkster-board-presence-person">
                      {avatar(person)}
                      {person.name}
                    </span>
                  ),
                  onSelect: () => props.onFollow?.(person.id),
                }))}
              />
            </Show>
          </Show>
        </div>
      )}
    </Show>
  );
}

/** Shared card chrome; the source owner supplies exposed controls and run state. */
export function ProductBoardCard(props: {
  readonly name: string;
  readonly kind: "workflow" | "blueprint";
  readonly children: JSX.Element;
  readonly lastRun: string;
  readonly running?: boolean;
  readonly disabled?: boolean;
  readonly error?: string | undefined;
  readonly onRun: () => void;
  readonly onStop: () => void;
  readonly onOpen?: (() => void) | undefined;
  readonly openBlueprint?: boolean;
  readonly onChooseInputs?: (() => void) | undefined;
  readonly onOpenLastRun?: (() => void) | undefined;
  readonly onContentHeight?: ((height: number) => void) | undefined;
  readonly onInputPosition?:
    | ((key: string, offset: number | undefined) => void)
    | undefined;
  readonly onRemove: () => void;
}) {
  let card!: HTMLDivElement;
  let fields!: HTMLDivElement;
  let inputs!: HTMLDivElement;
  onMount(() => {
    if (!props.onContentHeight && !props.onInputPosition) return;
    let frame = 0;
    let reported: string[] = [];
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const inputs = fields.parentElement!;
        if (card.offsetWidth === 0) return;
        const style = getComputedStyle(card);
        const children = [...card.children] as HTMLElement[];
        const height =
          children.reduce(
            (total, child) =>
              total +
              (child === inputs ? fields.offsetHeight : child.offsetHeight),
            0,
          ) +
          parseFloat(style.rowGap) * (children.length - 1) +
          parseFloat(style.paddingTop) +
          parseFloat(style.paddingBottom) +
          parseFloat(style.borderTopWidth) +
          parseFloat(style.borderBottomWidth);
        props.onContentHeight?.(height);
        const bounds = card.getBoundingClientRect();
        const scale = bounds.height / card.offsetHeight;
        const rows = [
          ...fields.querySelectorAll<HTMLElement>("[data-board-input-key]"),
        ];
        const keys = rows.map((row) => row.dataset["boardInputKey"]!);
        for (const key of reported)
          if (!keys.includes(key)) props.onInputPosition?.(key, undefined);
        for (const row of rows) {
          const rect = row.getBoundingClientRect();
          const middle = (rect.top + rect.bottom) / 2;
          props.onInputPosition?.(
            row.dataset["boardInputKey"]!,
            (middle - bounds.top) / scale,
          );
        }
        reported = keys;
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(fields);
    observer.observe(card.querySelector("header")!);
    observer.observe(card.querySelector("footer")!);
    fields.parentElement!.addEventListener("scroll", measure);
    createEffect(() => {
      void props.error;
      measure();
    });
    onCleanup(() => {
      observer.disconnect();
      fields.parentElement!.removeEventListener("scroll", measure);
      for (const key of reported) props.onInputPosition?.(key, undefined);
      cancelAnimationFrame(frame);
    });
  });
  return (
    <div
      ref={card}
      class="dinkster-board-card"
      onDblClick={(event) => {
        if (
          !(event.target as Element).closest("button, input, textarea, select")
        )
          props.onOpen?.();
      }}
    >
      <header class="dinkster-board-card-header">
        <ProductIcon
          icon={props.kind === "blueprint" ? BlueprintIcon : Workflow}
        />
        <span
          class="dinkster-board-card-name"
          data-tooltip-label={props.name}
          data-tooltip-visible-label
        >
          {props.name}
        </span>
        <Show when={props.kind === "blueprint"}>
          <span class="dinkster-board-card-badge">Blueprint</span>
        </Show>
        <ProductMenu
          label="Card actions"
          triggerName={`Actions for ${props.name}`}
          icon={Ellipsis}
          iconOnly
          fill="quiet"
          items={[
            ...(props.onOpen
              ? [
                  {
                    label: props.openBlueprint
                      ? "Open blueprint"
                      : "Open workflow",
                    icon: props.openBlueprint ? BlueprintIcon : Workflow,
                    onSelect: props.onOpen,
                  },
                ]
              : []),
            ...(props.onChooseInputs
              ? [
                  {
                    label: "Choose inputs",
                    icon: SlidersHorizontal,
                    onSelect: props.onChooseInputs,
                  },
                ]
              : []),
            ...(props.onOpenLastRun
              ? [
                  {
                    label: "Open last run",
                    icon: Play,
                    onSelect: props.onOpenLastRun,
                  },
                ]
              : []),
            ...(props.onOpen || props.onChooseInputs || props.onOpenLastRun
              ? ["separator" as const]
              : []),
            {
              label: "Remove from board",
              icon: Trash2,
              intent: "remove",
              onSelect: props.onRemove,
            },
          ]}
        />
      </header>
      <div ref={inputs} class="dinkster-board-card-inputs">
        <div ref={fields} class="dinkster-board-card-fields">
          {props.children}
        </div>
      </div>
      <ProductScrollbar target={() => inputs} />
      <Show when={props.error}>
        {(error) => (
          <p class="dinkster-board-card-error" role="alert">
            {error()}
          </p>
        )}
      </Show>
      <footer class="dinkster-board-card-footer">
        <ProductButton
          intent={props.running ? "neutral" : "add"}
          disabled={props.disabled && !props.running}
          onClick={() => (props.running ? props.onStop() : props.onRun())}
        >
          <ProductIcon icon={props.running ? Square : Play} />
          {props.running ? "Stop" : "Run"}
        </ProductButton>
        <span class="dinkster-metadata" role="status">
          {props.lastRun}
        </span>
      </footer>
    </div>
  );
}

/** Working actions below one selected result; both menu entrances share one list. */
export function ProductBoardResultBar(props: {
  readonly differences?:
    | readonly { readonly name: string; readonly value: string }[]
    | undefined;
  readonly onUseValues?: (() => void) | undefined;
  readonly continuation?:
    | {
        readonly kind: BoardMediaItem["kind"];
        readonly recent: readonly ProductMenuItem[];
        readonly onChooseWorkflow: () => void;
        readonly onChooseBlueprint: () => void;
      }
    | undefined;
  readonly onOpenWorkflow?: (() => void) | undefined;
  readonly onRemove: () => void;
  readonly actionsRef?: ((open: () => void) => void) | undefined;
}) {
  return (
    <div
      class="dinkster-board-take"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Show when={props.differences?.length}>
        <dl class="dinkster-board-take-values">
          <For each={props.differences}>
            {(field) => (
              <div>
                <dt>{field.name.toLowerCase()}</dt>
                <dd data-tooltip-label={field.value} data-tooltip-visible-label>
                  {field.value}
                </dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
      <div class="dinkster-board-result-bar">
        <Show when={props.onUseValues}>
          {(use) => (
            <ProductButton intent="add" onClick={use()}>
              <ProductIcon icon={CopyCheck} />
              Use these values
            </ProductButton>
          )}
        </Show>
        <Show when={props.continuation}>
          {(continuation) => (
            <>
              <ProductMenu
                label="Continue with"
                icon={ArrowRight}
                fill="quiet"
                heading={`Workflows that take a ${continuation().kind}`}
                items={[
                  ...(continuation().recent.length
                    ? continuation().recent
                    : [{ note: "None in this project" }]),
                  "separator",
                  {
                    label: "Choose a workflow...",
                    icon: Workflow,
                    onSelect: continuation().onChooseWorkflow,
                  },
                  {
                    label: "Choose a blueprint...",
                    icon: BlueprintIcon,
                    onSelect: continuation().onChooseBlueprint,
                  },
                ]}
              />
              <span class="dinkster-board-result-divider" role="separator" />
            </>
          )}
        </Show>
        <ProductMenu
          label="Result actions"
          icon={Ellipsis}
          iconOnly
          fill="quiet"
          ref={(control) => props.actionsRef?.(control.open)}
          items={[
            ...(props.onOpenWorkflow
              ? [
                  {
                    label: "Open workflow",
                    icon: Workflow,
                    onSelect: props.onOpenWorkflow,
                  },
                ]
              : []),
            {
              label: "Remove from board",
              icon: Trash2,
              onSelect: props.onRemove,
            },
          ]}
        />
      </div>
    </div>
  );
}

export interface ProductBoardProps {
  readonly store: BoardSession;
  readonly initialViewport?: Viewport | undefined;
  readonly onViewportChange?: (viewport: Viewport) => void;
  readonly sectionRun?: (id: string) => {
    readonly progress?: string | undefined;
    readonly onRun: () => void;
    readonly onRunAll: () => void;
    readonly onStop: () => void;
  };
  readonly fill?: boolean;
  readonly start?: {
    readonly hint: string;
    readonly or: string;
    readonly workflow: string;
  };
  readonly wheelNavigationMode?: WheelNavigationMode;
  readonly pendingRuns?: readonly {
    readonly job: string;
    readonly card: string;
    readonly places: readonly BoardRect[];
    readonly label: string;
    readonly running: boolean;
    readonly progress?: number;
  }[];
  readonly assetUrl: (asset: BoardAsset) => string;
  readonly viewControls: (view: {
    readonly zoom: number;
    readonly viewport: Viewport;
    readonly width: number;
    readonly height: number;
    readonly items: readonly BoardItem[];
    readonly onViewportChange: (viewport: Viewport) => void;
    readonly onFit: () => void;
    readonly onZoomBy: (factor: number) => void;
    readonly onZoomTo: (scale: number) => void;
  }) => JSX.Element;
  readonly card?: (
    item: Accessor<BoardCardItem>,
    remove: () => void,
    inputPosition: (
      key: string,
      offset: number | undefined,
      value: () => unknown,
    ) => void,
    draggedResult: Accessor<BoardMediaItem | undefined>,
  ) => JSX.Element;
  readonly onWireResult?: (
    itemId: string,
    cardId: string,
    inputKey: string,
  ) => void;
  readonly result?: (
    item: Accessor<BoardMediaItem>,
    select: (id: string) => void,
    remove: () => void,
    actionsRef: (open: () => void) => void,
  ) => JSX.Element;
  readonly onCompare?: ((items: readonly BoardMediaItem[]) => void) | undefined;
  /** Absent when the source kind is unavailable; cancellation resolves without an id. */
  readonly onAddCard?: {
    readonly workflow?: (point: {
      x: number;
      y: number;
    }) => string | undefined | Promise<string | undefined>;
    readonly blueprint?: (point: {
      x: number;
      y: number;
    }) => string | undefined | Promise<string | undefined>;
  };
  readonly onAddMedia?: (point: { x: number; y: number }) => void;
  readonly onDropMedia?: (
    event: DragEvent,
    point: { x: number; y: number },
  ) => void;
}

type BoardCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

function resizedRect(
  item: BoardItem,
  corner: BoardCorner,
  dx: number,
  dy: number,
) {
  const left = corner.endsWith("left");
  const top = corner.startsWith("top");
  let width = Math.max(BOARD_MIN_SIDE, item.rect.width + (left ? -dx : dx));
  let height = Math.max(BOARD_MIN_SIDE, item.rect.height + (top ? -dy : dy));
  if (item.kind === "picture" || item.kind === "video") {
    const change =
      Math.abs(dx / item.rect.width) >= Math.abs(dy / item.rect.height)
        ? (left ? -dx : dx) / item.rect.width
        : (top ? -dy : dy) / item.rect.height;
    const scale = Math.max(
      BOARD_MIN_SIDE / item.rect.width,
      BOARD_MIN_SIDE / item.rect.height,
      1 + change,
    );
    width = item.rect.width * scale;
    height = item.rect.height * scale;
  }
  return {
    x: item.rect.x + (left ? item.rect.width - width : 0),
    y: item.rect.y + (top ? item.rect.height - height : 0),
    width,
    height,
  };
}

function mediaLength(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "";
  const seconds = Math.round(value);
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`;
}

function BoardMedia(props: {
  item: BoardMediaItem;
  src: string;
  onMetadata: (metadata: {
    width?: number;
    height?: number;
    duration: number;
  }) => void;
}) {
  const [playing, setPlaying] = createSignal(false);
  const [duration, setDuration] = createSignal(props.item.asset.duration);
  const [elapsed, setElapsed] = createSignal(0);
  const [waveform, setWaveform] = createSignal("");
  const [waveformFailed, setWaveformFailed] = createSignal(false);
  const [playFailed, setPlayFailed] = createSignal(false);
  let media!: HTMLMediaElement;
  const mediaSource = createMemo(() => props.src);
  const fraction = () =>
    duration() ? Math.min(1, elapsed() / duration()!) : 0;
  const seek = (seconds: number) => {
    if (!Number.isFinite(duration()) || !duration()) return;
    media.currentTime = Math.max(0, Math.min(duration()!, seconds));
    setElapsed(media.currentTime);
  };
  const scrub = (event: PointerEvent) => {
    const target = event.currentTarget as Element;
    const bounds = target.getBoundingClientRect();
    seek(((event.clientX - bounds.left) / bounds.width) * (duration() ?? 0));
  };
  const scrubStart = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    target.focus();
    target.setPointerCapture(event.pointerId);
    scrub(event);
  };
  const scrubMove = (event: PointerEvent) => {
    if ((event.currentTarget as Element).hasPointerCapture(event.pointerId))
      scrub(event);
  };
  const scrubKey = (event: KeyboardEvent) => {
    const time =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? duration()
          : event.key === "ArrowRight"
            ? elapsed() + 1
            : event.key === "ArrowLeft"
              ? elapsed() - 1
              : undefined;
    if (time === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    seek(time);
  };
  const soundSource = createMemo(() =>
    props.item.kind === "sound" ? mediaSource() : undefined,
  );
  createEffect(() => {
    const src = soundSource();
    if (src === undefined) return;
    const controller = new AbortController();
    const context = new OfflineAudioContext(1, 1, 44100);
    let live = true;
    setWaveform("");
    setWaveformFailed(false);
    onCleanup(() => {
      live = false;
      controller.abort();
    });
    void (async () => {
      try {
        // @dinkster/ui has no dependency on @dinkster/client and reads media preview URLs directly.
        const response = await fetch(src, { signal: controller.signal });
        if (!response.ok) throw new Error("Audio preview could not be read");
        const audio = await context.decodeAudioData(
          await response.arrayBuffer(),
        );
        if (!live) return;
        const channels = Array.from(
          { length: audio.numberOfChannels },
          (_, channel) => audio.getChannelData(channel),
        );
        const peaks = Array.from({ length: 72 }, (_, index) => {
          const from = Math.floor((index * audio.length) / 72);
          const to = Math.floor(((index + 1) * audio.length) / 72);
          let peak = 0;
          for (const channel of channels)
            for (let sample = from; sample < to; sample += 1)
              peak = Math.max(peak, Math.abs(channel[sample]!));
          return peak;
        });
        setWaveform(
          peaks
            .map(
              (peak, index) =>
                `M${index * 4 + 2} ${36 - peak * 32}v${Math.max(1, peak * 64)}`,
            )
            .join(" "),
        );
        setDuration(audio.duration);
        props.onMetadata({ duration: audio.duration });
      } catch {
        if (live) setWaveformFailed(true);
      }
    })();
  });
  onCleanup(() => media?.pause());
  const unreadable = () =>
    props.item.kind === "sound" && (waveformFailed() || playFailed());
  const toggle = async () => {
    setPlayFailed(false);
    if (!media.paused) {
      media.pause();
      return;
    }
    try {
      await media.play();
    } catch {
      setPlayFailed(true);
    }
  };
  const metadata = () => {
    setDuration(media.duration);
    props.onMetadata(
      media instanceof HTMLVideoElement
        ? {
            width: media.videoWidth,
            height: media.videoHeight,
            duration: media.duration,
          }
        : { duration: media.duration },
    );
  };
  return (
    <div
      class="dinkster-board-media"
      data-kind={props.item.kind}
      data-unreadable={unreadable()}
    >
      <Show
        when={props.item.kind === "video"}
        fallback={
          <>
            <audio
              ref={(element) => {
                media = element;
              }}
              src={mediaSource()}
              preload="metadata"
              onLoadedMetadata={metadata}
              onError={() => setPlayFailed(true)}
              onPlay={() => setPlaying(true)}
              onTimeUpdate={() => setElapsed(media.currentTime)}
              onPause={() => {
                setElapsed(media.currentTime);
                setPlaying(false);
              }}
              onEnded={() => setPlaying(false)}
            />
          </>
        }
      >
        <video
          class="dinkster-board-picture"
          ref={(element) => {
            media = element;
          }}
          src={mediaSource()}
          preload="metadata"
          onLoadedMetadata={metadata}
          onPlay={() => setPlaying(true)}
          onTimeUpdate={() => setElapsed(media.currentTime)}
          onPause={() => {
            setElapsed(media.currentTime);
            setPlaying(false);
          }}
          onEnded={() => setPlaying(false)}
        />
      </Show>
      <Show when={unreadable()}>
        <div class="dinkster-board-unreadable" role="status">
          <span>{props.item.asset.name}</span>
          <span>This sound cannot be read</span>
        </div>
      </Show>
      <Show when={playFailed() && !unreadable()}>
        <span class="dinkster-board-media-message" role="status">
          Playback unavailable
        </span>
      </Show>
      <Show when={!unreadable()}>
        <div
          class="dinkster-board-media-control"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <ProductIconButton
            label={`${playing() ? "Pause" : "Play"} ${props.item.asset.name}`}
            icon={playing() ? Pause : Play}
            onClick={() => {
              void toggle();
            }}
          />
          <Show when={props.item.kind === "sound"}>
            <ProductAudioWaveform
              path={waveform()}
              ariaLabel={`Waveform of ${props.item.asset.name}`}
              duration={duration() ?? 0}
              value={elapsed()}
              onSeek={seek}
            />
          </Show>
          <Show when={props.item.kind === "video"}>
            <div
              class="dinkster-board-video-track"
              role="slider"
              tabindex={0}
              aria-label={`Seek ${props.item.asset.name}`}
              aria-valuemin={0}
              aria-valuemax={duration() ?? 0}
              aria-valuenow={elapsed()}
              onPointerDown={scrubStart}
              onPointerMove={scrubMove}
              onPointerUp={(event) =>
                event.currentTarget.releasePointerCapture(event.pointerId)
              }
              onKeyDown={scrubKey}
            >
              <span
                ref={(element) =>
                  createEffect(() => {
                    element.style.width = `${fraction() * 100}%`;
                  })
                }
              />
            </div>
          </Show>
          <Show
            when={
              props.item.kind === "video" &&
              duration() !== undefined &&
              Number.isFinite(duration())
            }
          >
            <span class="dinkster-board-media-time">
              {formatMediaClock(elapsed(), duration() ?? 0)} /{" "}
              {formatMediaClock(duration() ?? 0, duration() ?? 0)}
            </span>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** A board owns its camera and selection; every document edit goes through its store. */
export function ProductBoard(props: ProductBoardProps) {
  useFieldFocus();
  const [document, setDocument] = createSignal(props.store.doc);
  const [selected, setSelected] = createSignal<string>();
  const [secondSelected, setSecondSelected] = createSignal<string>();
  const select = (id: string | undefined) => {
    setSelected(id);
    setSecondSelected(undefined);
  };
  const compared = createMemo(() => {
    const first = document().items[selected() ?? ""];
    const second = document().items[secondSelected() ?? ""];
    return first?.kind === "picture" && second?.kind === "picture"
      ? [first, second]
      : undefined;
  });
  const [wire, setWire] = createSignal<{
    item: BoardMediaItem;
    x: number;
    y: number;
  }>();
  const [inputPositions, setInputPositions] = createSignal<
    ReadonlyMap<string, { offset: number; value: () => unknown }>
  >(new Map());
  const [editingSection, setEditingSection] = createSignal<string>();
  const [editingNote, setEditingNote] = createSignal<string>();
  const [tool, setTool] = createSignal<"select" | "note" | "section">("select");
  const [camera, updateCamera] = createSignal(
    props.initialViewport ?? { x: 16, y: 80, scale: 1 },
  );
  const setCamera = (viewport: Viewport) => {
    updateCamera(viewport);
    props.onViewportChange?.(viewport);
  };
  const [gridBounds, setGridBounds] = createSignal({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    density: 1,
  });
  let surface!: HTMLDivElement;
  let toolbar!: HTMLDivElement;
  onMount(() => {
    const corner = surface.querySelector(".canvas-corner-controls");
    let resolution: MediaQueryList | undefined;
    const measure = () => {
      const bounds = surface.getBoundingClientRect();
      const density = window.devicePixelRatio;
      setGridBounds({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        density,
      });
      resolution?.removeEventListener("change", measure);
      resolution = window.matchMedia(`(resolution: ${density}dppx)`);
      resolution.addEventListener("change", measure, { once: true });
      const tools = toolbar.getBoundingClientRect();
      const controls = corner?.getBoundingClientRect();
      const bottom =
        controls && tools.right + 8 > controls.left
          ? surface.getBoundingClientRect().bottom - controls.top + 8
          : 10;
      toolbar.style.bottom = `${bottom}px`;
    };
    const resize = new ResizeObserver(measure);
    resize.observe(surface);
    resize.observe(toolbar);
    if (corner) resize.observe(corner);
    window.addEventListener("resize", measure);
    onCleanup(() => {
      resize.disconnect();
      window.removeEventListener("resize", measure);
      resolution?.removeEventListener("change", measure);
    });
  });
  const gridMarks = createMemo(() => {
    const view = camera();
    const bounds = gridBounds();
    let spacing = 48;
    while (spacing * view.scale < 20) spacing *= 2;
    spacing *= view.scale;
    const pixel = 1 / bounds.density;
    // The center occupies one device pixel; whole-pixel arms make the total extent odd.
    const radius =
      Math.max(
        Math.ceil((5 * bounds.density - 1) / 2),
        Math.round((7 * view.scale * bounds.density - 1) / 2),
      ) * pixel;
    const snapX = (x: number) =>
      Math.round((x + bounds.x) * bounds.density) / bounds.density - bounds.x;
    const snapY = (y: number) =>
      Math.round((y + bounds.y) * bounds.density) / bounds.density - bounds.y;
    const startX =
      ((((view.x + spacing / 2) % spacing) + spacing) % spacing) - spacing;
    const startY =
      ((((view.y + spacing / 2) % spacing) + spacing) % spacing) - spacing;
    const marks: string[] = [];
    // Draw in screen space: fractional SVG pattern tiles are resampled even with crispEdges.
    for (let y = startY; y < bounds.height + radius; y += spacing) {
      const middleY = snapY(y);
      const top = middleY - radius;
      const bottom = middleY + radius + pixel;
      for (let x = startX; x < bounds.width + radius; x += spacing) {
        const middleX = snapX(x);
        const left = middleX - radius;
        const right = middleX + radius + pixel;
        marks.push(
          `M ${left} ${middleY} H ${middleX} V ${top} h ${pixel} V ${middleY} H ${right} v ${pixel} H ${middleX + pixel} V ${bottom} h ${-pixel} V ${middleY + pixel} H ${left} Z`,
        );
      }
    }
    return marks.join(" ");
  });
  const [preview, setPreview] = createSignal<{
    id: string;
    rect: BoardItem["rect"];
    moving: boolean;
  }>();
  createEffect(() => {
    setDocument(props.store.doc);
    onCleanup(props.store.document.subscribe(setDocument));
  });
  const point = (clientX: number, clientY: number) => {
    const bounds = surface.getBoundingClientRect();
    const view = camera();
    return {
      x: (clientX - bounds.left - view.x) / view.scale,
      y: (clientY - bounds.top - view.y) / view.scale,
    };
  };
  const center = () => {
    const bounds = surface.getBoundingClientRect();
    return point(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
  };
  const addCard = async (kind: "workflow" | "blueprint") => {
    const id = await props.onAddCard?.[kind]?.(center());
    if (id && props.store.doc.items[id]) setSelected(id);
  };
  const addNote = () => {
    const at = center();
    const result = props.store.dispatch({
      command: "board.item.add",
      params: {
        items: [
          {
            kind: "note",
            text: "",
            rect: { x: at.x - 130, y: at.y - 60, width: 260, height: 120 },
          },
        ],
      },
    });
    if (result.ok) {
      setSelected(result.created[0]);
      setEditingNote(result.created[0]);
    }
    setTool("select");
  };
  const zoom = (factor: number) => {
    const view = camera();
    const scale = clampScale(view.scale * factor);
    const x = surface.clientWidth / 2;
    const y = surface.clientHeight / 2;
    setCamera({
      x: x - ((x - view.x) * scale) / view.scale,
      y: y - ((y - view.y) * scale) / view.scale,
      scale,
    });
  };
  const fit = () => {
    const places = [
      ...Object.values(document().items).map((item) => item.rect),
      ...(props.pendingRuns ?? []).flatMap((run) => run.places),
    ];
    if (!places.length) {
      setCamera({ x: 16, y: 80, scale: 1 });
      return;
    }
    const left = Math.min(...places.map((place) => place.x));
    const top = Math.min(...places.map((place) => place.y));
    const right = Math.max(...places.map((place) => place.x + place.width));
    const bottom = Math.max(...places.map((place) => place.y + place.height));
    const scale = clampScale(
      Math.min(
        (surface.clientWidth - 100) / (right - left),
        (surface.clientHeight - 160) / (bottom - top),
        1,
      ),
    );
    setCamera({
      x: (surface.clientWidth - (right - left) * scale) / 2 - left * scale,
      y:
        80 +
        (surface.clientHeight - 160 - (bottom - top) * scale) / 2 -
        top * scale,
      scale,
    });
  };
  let cancelGesture: (() => void) | undefined;
  onCleanup(() => cancelGesture?.());
  const gesture = (
    event: PointerEvent,
    move: (event: PointerEvent) => void,
    end: (commit: boolean) => void,
  ) => {
    cancelGesture?.();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    const finish = (commit: boolean) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", cancel);
      if (target.hasPointerCapture(event.pointerId))
        target.releasePointerCapture(event.pointerId);
      cancelGesture = undefined;
      end(commit);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    cancelGesture = cancel;
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", cancel);
  };
  const beginItem = (
    event: PointerEvent,
    item: BoardItem,
    resize?: BoardCorner,
  ) => {
    if (event.button !== 0) return;
    if (
      event.shiftKey &&
      props.onCompare &&
      item.kind === "picture" &&
      document().items[selected() ?? ""]?.kind === "picture" &&
      selected() !== item.id
    ) {
      setSecondSelected(secondSelected() === item.id ? undefined : item.id);
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    select(item.id);
    if (
      (event.target as Element).closest(
        'input, textarea, button, select, [role="menu"]',
      )
    )
      return;
    event.stopPropagation();
    event.preventDefault();
    surface.focus({ preventScroll: true });
    const start = point(event.clientX, event.clientY);
    let rect = item.rect;
    gesture(
      event,
      (next) => {
        const at = point(next.clientX, next.clientY);
        const dx = at.x - start.x;
        const dy = at.y - start.y;
        if (resize) rect = resizedRect(item, resize, dx, dy);
        else rect = { ...item.rect, x: item.rect.x + dx, y: item.rect.y + dy };
        setPreview({ id: item.id, rect, moving: !resize });
      },
      (commit) => {
        setPreview(undefined);
        if (!commit) return;
        if (resize)
          props.store.dispatch({
            command: "board.item.resize",
            params: { id: item.id, rect },
          });
        else
          props.store.dispatch({
            command: "board.item.move",
            params: { moves: [{ id: item.id, x: rect.x, y: rect.y }] },
          });
      },
    );
  };
  const backgroundDown: JSX.EventHandler<HTMLDivElement, PointerEvent> = (
    event,
  ) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (
      (event.target as Element).closest(
        "[data-board-item], .dinkster-canvas-hint button, .dinkster-board-toolbar, .canvas-corner-controls",
      )
    )
      return;
    surface.focus({ preventScroll: true });
    select(undefined);
    setEditingNote(undefined);
    if (tool() !== "select" && event.button === 0) {
      event.preventDefault();
      const at = point(event.clientX, event.clientY);
      const result = props.store.dispatch({
        command: "board.item.add",
        params: {
          items: [
            tool() === "note"
              ? {
                  kind: "note",
                  text: "",
                  rect: { ...at, width: 260, height: 120 },
                }
              : {
                  kind: "section",
                  name: "New section",
                  rect: { ...at, width: 560, height: 360 },
                },
          ],
        },
      });
      if (result.ok) {
        setSelected(result.created[0]);
        if (tool() === "note") setEditingNote(result.created[0]);
      }
      setTool("select");
      return;
    }
    const start = { x: event.clientX, y: event.clientY, view: camera() };
    gesture(
      event,
      (next) =>
        setCamera({
          ...start.view,
          x: start.view.x + next.clientX - start.x,
          y: start.view.y + next.clientY - start.y,
        }),
      (commit) => {
        if (!commit) setCamera(start.view);
      },
    );
  };
  const itemRect = (item: BoardItem) => {
    const current = preview();
    if (!current) return item.rect;
    if (current.id === item.id) return current.rect;
    const moving = document().items[current.id];
    if (
      current.moving &&
      moving?.kind === "section" &&
      sectionMembers(document(), moving.id).includes(item.id)
    ) {
      return {
        ...item.rect,
        x: item.rect.x + current.rect.x - moving.rect.x,
        y: item.rect.y + current.rect.y - moving.rect.y,
      };
    }
    return item.rect;
  };
  const history = createMemo(() => {
    const board = document();
    const groups = new Map<
      string,
      {
        readonly card: string;
        readonly places: readonly {
          readonly id: string;
          readonly rect: BoardRect;
        }[];
      }
    >(
      Object.entries(board.runs ?? {}).map(([job, run]) => [
        job,
        {
          card: run.card,
          places: run.items.flatMap((id) => {
            const item = board.items[id];
            return item && "asset" in item
              ? [{ id, rect: itemRect(item) }]
              : [];
          }),
        },
      ]),
    );
    for (const run of props.pendingRuns ?? [])
      groups.set(run.job, {
        card: run.card,
        places: run.places.map((rect, index) => ({
          id: `${run.job}-${index}`,
          rect,
        })),
      });
    return [...groups].flatMap(([job, run]) => {
      const card = board.items[run.card];
      if (
        !card ||
        (card.kind !== "workflow" && card.kind !== "blueprint") ||
        !run.places.length
      )
        return [];
      const from = itemRect(card);
      const startX = from.x + from.width;
      const startY = from.y + from.height / 2;
      return run.places.map(({ id, rect }) => {
        const x = rect.x;
        const endY = rect.y + rect.height / 2;
        const bend = (startX + x) / 2;
        return {
          job,
          from: card.id,
          to: id,
          x,
          y: endY,
          path: `M ${startX} ${startY} C ${bend} ${startY}, ${bend} ${endY}, ${x} ${endY}`,
        };
      });
    });
  });
  const continuations = createMemo(() =>
    Object.values(document().items).flatMap((card) => {
      if (card.kind !== "workflow" && card.kind !== "blueprint") return [];
      return (card.continuedFrom ?? []).flatMap((reference) => {
        const origin = document().items[reference.itemId];
        if (!origin || !("asset" in origin)) return [];
        const position = inputPositions().get(
          JSON.stringify([card.id, reference.inputKey]),
        );
        if (!position) return [];
        const value = position.value();
        const files = Array.isArray(value) ? value : [value];
        if (
          !files.some(
            (file) =>
              file !== null &&
              typeof file === "object" &&
              !Array.isArray(file) &&
              file["digest"] === origin.asset.digest,
          )
        )
          return [];
        const from = itemRect(origin);
        const to = itemRect(card);
        const startX = from.x + from.width;
        const startY = from.y + from.height / 2;
        const endY = to.y + position.offset;
        const bend = (startX + to.x) / 2;
        return [
          {
            id: JSON.stringify([card.id, reference.inputKey]),
            from: origin.id,
            to: card.id,
            x: to.x,
            y: endY,
            path: `M ${startX} ${startY} C ${bend} ${startY}, ${bend} ${endY}, ${to.x} ${endY}`,
          },
        ];
      });
    }),
  );
  const tracedLines = createMemo(() => {
    const lines = [...history(), ...continuations()];
    const traced = new Set<(typeof lines)[number]>();
    const id = selected();
    if (!id) return traced;
    // Walk each direction independently: a selected result does not trace unused siblings.
    for (const direction of ["from", "to"] as const) {
      const adjacent = new Map<string, (typeof lines)[number][]>();
      for (const line of lines) {
        const key = line[direction];
        const group = adjacent.get(key) ?? [];
        group.push(line);
        adjacent.set(key, group);
      }
      const pending = [id];
      const visited = new Set<string>();
      while (pending.length) {
        const current = pending.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        for (const line of adjacent.get(current) ?? []) {
          traced.add(line);
          pending.push(line[direction === "from" ? "to" : "from"]);
        }
      }
    }
    return traced;
  });
  let touches:
    | readonly [{ x: number; y: number }, { x: number; y: number }]
    | undefined;
  const touchPoints = (event: TouchEvent) => {
    if (event.touches.length !== 2) return undefined;
    const bounds = surface.getBoundingClientRect();
    return [0, 1].map((index) => ({
      x: event.touches[index]!.clientX - bounds.left,
      y: event.touches[index]!.clientY - bounds.top,
    })) as [{ x: number; y: number }, { x: number; y: number }];
  };
  return (
    <div
      class="dinkster-board"
      data-fill={props.fill ? "true" : undefined}
      ref={surface}
      tabindex={0}
      role="region"
      aria-label="Board"
      onPointerDown={backgroundDown}
      onTouchStart={(event) => {
        touches = touchPoints(event);
        if (touches) cancelGesture?.();
      }}
      onTouchMove={(event) => {
        const next = touchPoints(event);
        if (touches && next)
          setCamera(
            touchNavViewport(
              camera(),
              touches[0],
              touches[1],
              next[0],
              next[1],
            ),
          );
        touches = next;
      }}
      onTouchEnd={() => {
        touches = undefined;
      }}
      onTouchCancel={() => {
        touches = undefined;
      }}
      onDragOver={(event) => {
        if (props.onDropMedia) event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        props.onDropMedia?.(event, point(event.clientX, event.clientY));
      }}
      onWheel={(event) => {
        if (
          (event.target as Element).closest(
            "textarea, input, .dinkster-board-card-inputs",
          )
        )
          return;
        event.preventDefault();
        const bounds = surface.getBoundingClientRect();
        setCamera(
          wheelNavigationViewport(
            camera(),
            {
              screenX: event.clientX - bounds.left,
              screenY: event.clientY - bounds.top,
              deltaX: event.deltaX,
              deltaY: event.deltaY,
              deltaMode: event.deltaMode,
              pageWidth: bounds.width,
              pageHeight: bounds.height,
              ctrlKey: event.ctrlKey,
            },
            props.wheelNavigationMode ?? "zoom",
          ),
        );
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          cancelGesture?.();
          if (editingNote()) {
            (event.target as HTMLElement).blur();
            setEditingNote(undefined);
            surface.focus({ preventScroll: true });
            return;
          }
          setEditingSection(undefined);
          select(undefined);
          setTool("select");
          surface.focus({ preventScroll: true });
          return;
        }
        if (
          (event.target as Element).closest(
            'input, textarea, audio, video, button, select, [role="menu"]',
          )
        )
          return;
        if (
          event.key === "Enter" &&
          document().items[selected() ?? ""]?.kind === "note"
        ) {
          event.preventDefault();
          setEditingNote(selected());
        }
        if (
          event.key === "Enter" &&
          document().items[selected() ?? ""]?.kind === "section"
        ) {
          event.preventDefault();
          setEditingSection(selected());
        }
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          if (event.shiftKey) props.store.redo();
          else props.store.undo();
        }
        if (
          (event.key === "Delete" || event.key === "Backspace") &&
          selected()
        ) {
          event.preventDefault();
          props.store.dispatch({
            command: "board.item.remove",
            params: { ids: [selected()!] },
          });
          setSelected(undefined);
        }
      }}
    >
      <svg class="dinkster-board-world" width="100%" height="100%">
        <path class="dinkster-board-grid" d={gridMarks()} />
        <g
          transform={`translate(${camera().x} ${camera().y}) scale(${camera().scale})`}
        >
          <For each={["sections", "items"] as const}>
            {(layer) => (
              <>
                <Show when={layer === "items"}>
                  <g class="dinkster-board-lines" aria-hidden="true">
                    <For each={history()}>
                      {(line) => (
                        <g data-traced={tracedLines().has(line)}>
                          <path
                            class="dinkster-board-history"
                            data-board-history={line.job}
                            d={line.path}
                          />
                          <circle cx={line.x - 2.6} cy={line.y} r="2.6" />
                        </g>
                      )}
                    </For>
                    <For each={continuations()}>
                      {(line) => (
                        <g data-traced={tracedLines().has(line)}>
                          <path
                            data-board-continuation={line.id}
                            d={line.path}
                          />
                          <circle cx={line.x - 2.6} cy={line.y} r="2.6" />
                        </g>
                      )}
                    </For>
                  </g>
                </Show>
                <For
                  each={boardPaintOrder(document())
                    .filter(
                      (item) =>
                        (item.kind === "section") === (layer === "sections"),
                    )
                    .map((item) => item.id)}
                >
                  {(id) => {
                    const item = () => document().items[id]!;
                    const initialItem = item();
                    let element!: HTMLDivElement;
                    let openActions: (() => void) | undefined;
                    const [metadata, setMetadata] = createSignal<{
                      width?: number;
                      height?: number;
                      duration?: number;
                    }>("asset" in initialItem ? initialItem.asset : {});
                    const facts = () => {
                      const value = metadata();
                      return [
                        item().kind !== "sound" && value.width && value.height
                          ? `${value.width} x ${value.height}`
                          : "",
                        item().kind !== "picture"
                          ? mediaLength(value.duration)
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" / ");
                    };
                    createEffect(() => {
                      const rect = itemRect(item());
                      element.style.width = `${rect.width}px`;
                      element.style.height = `${rect.height}px`;
                    });
                    return (
                      <foreignObject
                        x={itemRect(item()).x}
                        y={itemRect(item()).y}
                        width={itemRect(item()).width + 40}
                        height={itemRect(item()).height + 40}
                        overflow="visible"
                      >
                        <div
                          ref={element}
                          class="dinkster-board-item"
                          data-board-item={id}
                          data-kind={item().kind}
                          data-selected={
                            selected() === id || secondSelected() === id
                          }
                          data-drop-target={
                            preview()?.moving &&
                            document().items[preview()!.id] !== undefined &&
                            boardDropSection(
                              document(),
                              document().items[preview()!.id]!,
                              preview()!.rect,
                            ) === id
                          }
                          onPointerDown={(event) => beginItem(event, item())}
                          onDblClick={() => {
                            if (item().kind === "note") setEditingNote(id);
                          }}
                          onContextMenu={(event) => {
                            if (!props.result || !("asset" in item())) return;
                            event.preventDefault();
                            event.stopPropagation();
                            setSelected(id);
                            queueMicrotask(() => {
                              if (selected() === id) openActions?.();
                            });
                          }}
                        >
                          <Show
                            when={((item) =>
                              (item.kind === "workflow" ||
                                item.kind === "blueprint") &&
                              item)(item())}
                          >
                            {(card) =>
                              props.card?.(
                                card,
                                () => {
                                  props.store.dispatch({
                                    command: "board.item.remove",
                                    params: { ids: [id] },
                                  });
                                  if (selected() === id) setSelected(undefined);
                                },
                                (key, offset, value) => {
                                  const positionKey = JSON.stringify([id, key]);
                                  const previous =
                                    inputPositions().get(positionKey);
                                  if (
                                    previous?.offset === offset &&
                                    previous?.value === value
                                  )
                                    return;
                                  setInputPositions((positions) => {
                                    const next = new Map(positions);
                                    if (offset === undefined)
                                      next.delete(positionKey);
                                    else
                                      next.set(positionKey, { offset, value });
                                    return next;
                                  });
                                },
                                () => wire()?.item,
                              )
                            }
                          </Show>
                          <Show when={props.onWireResult && "asset" in item()}>
                            <div class="dinkster-board-result-handle">
                              <ProductIconButton
                                icon={Circle}
                                label="Drag result to a field"
                                onPointerDown={(event) => {
                                  if (event.button !== 0) return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  const result = item() as BoardMediaItem;
                                  setSelected(id);
                                  surface.focus({ preventScroll: true });
                                  setWire({
                                    item: result,
                                    ...point(event.clientX, event.clientY),
                                  });
                                  let target: HTMLElement | undefined;
                                  const update = (next: PointerEvent) => {
                                    target?.removeAttribute(
                                      "data-board-result-over",
                                    );
                                    target =
                                      globalThis.document
                                        .elementFromPoint(
                                          next.clientX,
                                          next.clientY,
                                        )
                                        ?.closest<HTMLElement>(
                                          "[data-board-result-target]",
                                        ) ?? undefined;
                                    if (!surface.contains(target ?? null))
                                      target = undefined;
                                    target?.setAttribute(
                                      "data-board-result-over",
                                      "true",
                                    );
                                    setWire({
                                      item: result,
                                      ...point(next.clientX, next.clientY),
                                    });
                                  };
                                  gesture(event, update, (commit) => {
                                    const cardId =
                                      target?.closest<HTMLElement>(
                                        "[data-board-item]",
                                      )?.dataset["boardItem"];
                                    const inputKey =
                                      target?.dataset["boardResultTarget"];
                                    target?.removeAttribute(
                                      "data-board-result-over",
                                    );
                                    setWire(undefined);
                                    if (
                                      commit &&
                                      cardId &&
                                      inputKey &&
                                      props.store.doc.items[id] === result
                                    )
                                      props.onWireResult?.(
                                        id,
                                        cardId,
                                        inputKey,
                                      );
                                  });
                                }}
                              />
                            </div>
                          </Show>
                          <Show
                            when={((item) => item.kind === "picture" && item)(
                              item(),
                            )}
                          >
                            {(picture) => (
                              <ProductImage
                                src={props.assetUrl(picture().asset)}
                                alt={picture().asset.name}
                                onLoad={(event) =>
                                  setMetadata({
                                    width: event.currentTarget.naturalWidth,
                                    height: event.currentTarget.naturalHeight,
                                  })
                                }
                              />
                            )}
                          </Show>
                          <Show
                            when={((item) =>
                              (item.kind === "video" ||
                                item.kind === "sound") &&
                              item)(item())}
                          >
                            {(media) => (
                              <BoardMedia
                                item={media()}
                                src={props.assetUrl(media().asset)}
                                onMetadata={setMetadata}
                              />
                            )}
                          </Show>
                          <Show
                            when={((item) => item.kind === "note" && item)(
                              item(),
                            )}
                          >
                            {(note) => (
                              <Show
                                when={editingNote() === id}
                                fallback={
                                  <div class="dinkster-board-note-text">
                                    {note().text}
                                  </div>
                                }
                              >
                                <ProductTextArea
                                  aria-label="Note text"
                                  value={note().text}
                                  ref={(input) =>
                                    queueMicrotask(() => input.focus())
                                  }
                                  onFocus={() => setSelected(id)}
                                  onBlur={() => setEditingNote(undefined)}
                                  onChange={(event) =>
                                    props.store.dispatch({
                                      command: "board.note.edit",
                                      params: {
                                        id,
                                        text: event.currentTarget.value,
                                      },
                                    })
                                  }
                                />
                              </Show>
                            )}
                          </Show>
                          <Show
                            when={((item) => item.kind === "section" && item)(
                              item(),
                            )}
                          >
                            {(section) => (
                              <div
                                class="dinkster-board-section-name"
                                onPointerDown={(event) => {
                                  event.stopPropagation();
                                  setSelected(id);
                                  if (
                                    !(event.target as Element).closest(
                                      "input, button",
                                    )
                                  )
                                    surface.focus({ preventScroll: true });
                                }}
                                onDblClick={(event) => {
                                  if (
                                    !(event.target as Element).closest("button")
                                  )
                                    setEditingSection(id);
                                }}
                              >
                                <span class="dinkster-board-section-title">
                                  <Show
                                    when={editingSection() === id}
                                    fallback={section().name}
                                  >
                                    <ProductTextInput
                                      aria-label="Section name"
                                      value={section().name}
                                      ref={(input) =>
                                        queueMicrotask(() => {
                                          input.focus();
                                          input.select();
                                        })
                                      }
                                      onBlur={(event) => {
                                        if (editingSection() !== id) return;
                                        props.store.dispatch({
                                          command: "board.section.rename",
                                          params: {
                                            id,
                                            name: event.currentTarget.value,
                                          },
                                        });
                                        setEditingSection(undefined);
                                      }}
                                      onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                          event.preventDefault();
                                          event.currentTarget.blur();
                                          surface.focus({
                                            preventScroll: true,
                                          });
                                        }
                                      }}
                                    />
                                  </Show>
                                </span>
                                <Show when={props.sectionRun?.(id)}>
                                  {(run) => (
                                    <>
                                      <Show when={run().progress}>
                                        {(progress) => (
                                          <span
                                            class="dinkster-metadata"
                                            role="status"
                                          >
                                            {progress()}
                                          </span>
                                        )}
                                      </Show>
                                      <ProductButton
                                        intent={
                                          run().progress ? "neutral" : "add"
                                        }
                                        onClick={() =>
                                          run().progress
                                            ? run().onStop()
                                            : run().onRun()
                                        }
                                      >
                                        <ProductIcon
                                          icon={run().progress ? Square : Play}
                                        />
                                        {run().progress ? "Stop" : "Run"}
                                      </ProductButton>
                                      <ProductMenu
                                        label={`More for ${section().name}`}
                                        iconOnly
                                        icon={Ellipsis}
                                        items={[
                                          {
                                            label: "Run all",
                                            icon: Play,
                                            onSelect: () => run().onRunAll(),
                                          },
                                        ]}
                                      />
                                    </>
                                  )}
                                </Show>
                              </div>
                            )}
                          </Show>
                          <Show
                            when={selected() === id || secondSelected() === id}
                          >
                            <Show
                              when={
                                selected() === id &&
                                ((item) => "asset" in item && item)(item())
                              }
                            >
                              {(media) => (
                                <div
                                  class="dinkster-board-result-caption"
                                  onPointerDown={(event) =>
                                    event.stopPropagation()
                                  }
                                  onKeyDown={(event) => event.stopPropagation()}
                                  ref={(caption) => {
                                    const place = () => {
                                      const scale = camera().scale;
                                      const bounds =
                                        surface.getBoundingClientRect();
                                      const anchor =
                                        element.getBoundingClientRect();
                                      const placement = placeFloatingSurface({
                                        surface: {
                                          width: caption.offsetWidth * scale,
                                          height: caption.offsetHeight * scale,
                                        },
                                        anchor,
                                        bounds,
                                        direction: "inline",
                                        margin: semanticDesignTokens.space[8],
                                        gap:
                                          semanticDesignTokens.space[16] *
                                          scale,
                                      });
                                      caption.style.left = `${(placement.left - anchor.left) / scale}px`;
                                      caption.style.top = `${(placement.top - anchor.top) / scale}px`;
                                    };
                                    createEffect(() => {
                                      camera();
                                      item();
                                      queueMicrotask(place);
                                    });
                                    const resize = new ResizeObserver(place);
                                    onMount(() => {
                                      resize.observe(caption);
                                      resize.observe(surface);
                                      place();
                                    });
                                    onCleanup(() => resize.disconnect());
                                  }}
                                >
                                  <Show when={!compared()}>
                                    <div class="dinkster-board-caption">
                                      <span
                                        class="dinkster-board-caption-name"
                                        data-tooltip-label={media().asset.name}
                                        data-tooltip-visible-label
                                      >
                                        {media().asset.name}
                                      </span>
                                      <Show when={facts()}>
                                        {(value) => <span>{value()}</span>}
                                      </Show>
                                    </div>
                                  </Show>
                                  <Show
                                    when={!compared()}
                                    fallback={
                                      <div class="dinkster-board-take">
                                        <div class="dinkster-board-result-bar">
                                          <ProductButton
                                            intent="add"
                                            onClick={() =>
                                              props.onCompare?.(compared()!)
                                            }
                                          >
                                            <ProductIcon icon={Columns2} />
                                            Compare
                                          </ProductButton>
                                          <span
                                            class="dinkster-board-result-divider"
                                            role="separator"
                                          />
                                          <ProductMenu
                                            label="Selected results actions"
                                            icon={Ellipsis}
                                            iconOnly
                                            fill="quiet"
                                            items={[
                                              {
                                                label: "Remove from board",
                                                icon: Trash2,
                                                onSelect: () => {
                                                  props.store.dispatch({
                                                    command:
                                                      "board.item.remove",
                                                    params: {
                                                      ids: compared()!.map(
                                                        (item) => item.id,
                                                      ),
                                                    },
                                                  });
                                                  select(undefined);
                                                },
                                              },
                                            ]}
                                          />
                                        </div>
                                      </div>
                                    }
                                  >
                                    {props.result?.(
                                      media,
                                      select,
                                      () => {
                                        props.store.dispatch({
                                          command: "board.item.remove",
                                          params: { ids: [id] },
                                        });
                                        select(undefined);
                                      },
                                      (open) => {
                                        openActions = open;
                                      },
                                    )}
                                  </Show>
                                </div>
                              )}
                            </Show>
                            <For
                              each={
                                [
                                  "bottom-right",
                                  "top-left",
                                  "top-right",
                                  "bottom-left",
                                ] as const
                              }
                            >
                              {(corner) => (
                                <div
                                  class="dinkster-board-resize"
                                  data-corner={corner}
                                  role="separator"
                                  aria-label={
                                    corner === "bottom-right"
                                      ? "Resize item"
                                      : `Resize ${corner.replace("-", " ")}`
                                  }
                                  aria-orientation="horizontal"
                                  tabindex={0}
                                  onPointerDown={(event) =>
                                    beginItem(event, item(), corner)
                                  }
                                  onKeyDown={(event) => {
                                    const dx =
                                      event.key === "ArrowRight"
                                        ? 10
                                        : event.key === "ArrowLeft"
                                          ? -10
                                          : 0;
                                    const dy =
                                      event.key === "ArrowDown"
                                        ? 10
                                        : event.key === "ArrowUp"
                                          ? -10
                                          : 0;
                                    if (!dx && !dy) return;
                                    event.preventDefault();
                                    props.store.dispatch({
                                      command: "board.item.resize",
                                      params: {
                                        id,
                                        rect: resizedRect(
                                          item(),
                                          corner,
                                          dx,
                                          dy,
                                        ),
                                      },
                                    });
                                    queueMicrotask(() =>
                                      surface
                                        .querySelector<HTMLElement>(
                                          `[data-board-item="${id}"] [data-corner="${corner}"]`,
                                        )
                                        ?.focus({ preventScroll: true }),
                                    );
                                  }}
                                />
                              )}
                            </For>
                          </Show>
                        </div>
                      </foreignObject>
                    );
                  }}
                </For>
              </>
            )}
          </For>
          <For each={props.pendingRuns ?? []}>
            {(run) => (
              <For each={run.places}>
                {(place) => (
                  <foreignObject
                    x={place.x}
                    y={place.y}
                    width={place.width}
                    height={place.height}
                    data-board-pending={run.job}
                  >
                    <div class="dinkster-board-pending">
                      <span>
                        {!run.running || run.progress === undefined
                          ? run.label
                          : `${run.label} ${Math.round(run.progress * 100)}%`}
                      </span>
                      <Show when={run.running}>
                        <ProductProgress
                          label="Run progress"
                          value={run.progress}
                        />
                      </Show>
                    </div>
                  </foreignObject>
                )}
              </For>
            )}
          </For>
          <Show when={wire()}>
            {(drag) => {
              const from = () => itemRect(drag().item);
              const start = () => from().x + from().width;
              const middle = () => from().y + from().height / 2;
              const bend = () => (start() + drag().x) / 2;
              return (
                <path
                  class="dinkster-board-wire"
                  d={`M ${start()} ${middle()} C ${bend()} ${middle()}, ${bend()} ${drag().y}, ${drag().x} ${drag().y}`}
                />
              );
            }}
          </Show>
        </g>
      </svg>
      <Show
        when={
          Object.keys(document().items).length === 0 &&
          !props.pendingRuns?.length
        }
      >
        <ProductCanvasHint
          testId="board-empty-hint"
          hint={props.start?.hint ?? "Drop pictures, video or sound here"}
          or={props.start?.or ?? "or"}
          action={
            props.onAddCard?.workflow
              ? {
                  icon: boardKindIcons.workflow,
                  label: props.start?.workflow ?? "add a workflow",
                  onClick: () => void addCard("workflow"),
                }
              : undefined
          }
        />
      </Show>
      <div
        ref={toolbar}
        class="dinkster-board-toolbar"
        role="toolbar"
        aria-label="Board tools"
      >
        <ProductIconButton
          label="Select"
          icon={MousePointer2}
          aria-pressed={tool() === "select"}
          onClick={() => setTool("select")}
        />
        <ProductIconButton
          label="Add note"
          icon={boardKindIcons.note}
          aria-pressed={tool() === "note"}
          onClick={() => setTool("note")}
        />
        <ProductIconButton
          label="Add section"
          icon={SquareDashed}
          aria-pressed={tool() === "section"}
          onClick={() => setTool("section")}
        />
        <Show
          when={
            props.onAddMedia ||
            props.onAddCard?.workflow ||
            props.onAddCard?.blueprint
          }
        >
          <ProductMenu
            label="Add"
            icon={Plus}
            fill="quiet"
            items={[
              ...(props.onAddMedia
                ? [
                    {
                      label: "Media",
                      icon: boardKindIcons.media,
                      onSelect: () => props.onAddMedia?.(center()),
                    },
                  ]
                : []),
              ...(props.onAddCard?.workflow
                ? [
                    {
                      label: "Workflow",
                      icon: boardKindIcons.workflow,
                      onSelect: () => void addCard("workflow"),
                    },
                  ]
                : []),
              ...(props.onAddCard?.blueprint
                ? [
                    {
                      label: "Blueprint",
                      icon: BlueprintIcon,
                      onSelect: () => void addCard("blueprint"),
                    },
                  ]
                : []),
            ]}
          />
        </Show>
        <ProductIconButton
          label="Undo"
          icon={Undo2}
          disabled={!document() || !props.store.canUndo}
          onClick={() => props.store.undo()}
        />
        <ProductIconButton
          label="Redo"
          icon={Redo2}
          disabled={!document() || !props.store.canRedo}
          onClick={() => props.store.redo()}
        />
      </div>
      {props.viewControls({
        get zoom() {
          return camera().scale;
        },
        get viewport() {
          return camera();
        },
        get width() {
          return gridBounds().width;
        },
        get height() {
          return gridBounds().height;
        },
        get items() {
          return Object.values(document().items).map((item) => ({
            ...item,
            rect: itemRect(item),
          }));
        },
        onViewportChange: setCamera,
        onFit: fit,
        onZoomBy: zoom,
        onZoomTo: (scale) => zoom(scale / camera().scale),
      })}
    </div>
  );
}
