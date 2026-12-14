import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
} from "solid-js";
import type { NodePreview } from "@dinkster/canvas";
import { fetchRequest } from "@dinkster/client";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Pause from "lucide-solid/icons/pause";
import Play from "lucide-solid/icons/play";
import Repeat from "lucide-solid/icons/repeat";
import {
  formatMediaClock,
  ProductAudioWaveform,
  ProductFieldError,
  ProductIconButton,
  ProductPanelMessage,
} from "@dinkster/ui";
import { MediaVolume } from "./MediaVolume.js";
import { audioNumber } from "./audio-preview.js";
import { useAppMessage } from "./locale.js";
import { failureMessage } from "./request-failure.js";

/** Shared Canvas/App transport. Its gain, loop and playhead are never graph values. */
export function AudioTransport(props: {
  readonly media: NodePreview;
  readonly interactive?: boolean;
  readonly row?: boolean;
  readonly decodeWaveform?: boolean;
  readonly onActiveChange?: (active: boolean) => void;
  /** The sound's length in seconds, for a heading that shows it. */
  readonly onDuration?: (seconds: number) => void;
}) {
  const message = useAppMessage();
  let element: HTMLAudioElement | undefined;
  let playerRow: HTMLDivElement | undefined;
  let timeLabel: HTMLSpanElement | undefined;
  let abort: AbortController | undefined;
  let start = 0;
  let span = 0;
  let resume = false;
  let focused = false;
  let urls: string[] = [];
  let detached = Promise.resolve();
  const [src, setSrc] = createSignal<string>();
  const [waveform, setWaveform] = createSignal<string>();
  const [waveformPath, setWaveformPath] = createSignal<string>();
  const [time, setTime] = createSignal(0);
  const [nativeDuration, setNativeDuration] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal("");
  const [batch, setBatch] = createSignal(0);
  const [loop, setLoop] = createSignal(false);
  const [gain, setGain] = createSignal(1);
  createEffect(() => {
    if (!playing()) return;
    let frame: number;
    const update = () => {
      if (!busy()) setTime(start + (element?.currentTime ?? 0));
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    onCleanup(() => cancelAnimationFrame(frame));
  });
  const meta = () => props.media.audio?.meta ?? {};
  const duration = () =>
    props.media.audio
      ? (audioNumber(meta(), "duration") ?? 0)
      : nativeDuration();
  const empty = () =>
    props.media.audio !== undefined && audioNumber(meta(), "duration") === 0;
  createEffect(() => props.onDuration?.(duration()));
  const batches = () =>
    Math.max(1, Math.trunc(audioNumber(meta(), "batch") ?? 1));
  const release = () => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
  };
  const blobUrl = (bytes: ArrayBuffer, type: string) => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    urls.push(url);
    return url;
  };
  const active = () => props.onActiveChange?.(focused || playing());
  const canSeek = () =>
    !failure() &&
    duration() > 0 &&
    (props.media.audio === undefined || props.media.audio.canScrub === true);
  const seek = (position: number) => {
    void load(
      Math.min(position, Math.max(0, duration() - 0.01)),
      batch(),
      playing() || resume,
    );
  };
  const timeText = createMemo(
    () =>
      `${formatMediaClock(time(), duration())}${duration() > 0 ? ` / ${formatMediaClock(duration(), duration())}` : ""}`,
  );
  const [timeFits, setTimeFits] = createSignal(true);
  createEffect(() => {
    timeText();
    batches();
    if (failure() || empty()) return;
    let current = true;
    let observer: ResizeObserver | undefined;
    onCleanup(() => {
      current = false;
      observer?.disconnect();
    });
    // Keep time whole without letting a long duration set the player's width.
    queueMicrotask(() => {
      const row = playerRow,
        label = timeLabel;
      if (!current || !row || !label) return;
      const fit = () => {
        const children = [...row.children] as HTMLElement[];
        const controlsWidth = children
          .filter(
            (child) =>
              child !== label &&
              !child.classList.contains("audio-waveform") &&
              !child.classList.contains("media-player-gap"),
          )
          .reduce((sum, child) => sum + child.offsetWidth, 0);
        const spacing = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
        const margin =
          Number.parseFloat(getComputedStyle(label).marginLeft) || 0;
        setTimeFits(
          label.scrollWidth <=
            row.clientWidth -
              controlsWidth -
              spacing * (children.length - 1) -
              margin,
        );
      };
      fit();
      observer = new ResizeObserver(fit);
      observer.observe(row);
    });
  });
  const load = async (
    position: number,
    selectedBatch: number,
    autoplay: boolean,
  ) => {
    const audio = props.media.audio;
    if (!audio) {
      if (element) element.currentTime = position;
      setTime(position);
      return;
    }
    abort?.abort();
    const request = new AbortController();
    abort = request;
    element?.pause();
    resume = autoplay;
    setBusy(true);
    setFailure("");
    setTime(position);
    const deadline = setTimeout(() => {
      request.abort();
      resume = false;
      setSrc(undefined);
      setBusy(false);
      setFailure(
        failureMessage(
          new DOMException("Audio request timed out", "TimeoutError"),
          message("audioPreview.loadFailed"),
        ),
      );
    }, 10_000);
    request.signal.addEventListener("abort", () => clearTimeout(deadline), {
      once: true,
    });
    try {
      const result = await audio.load(position, selectedBatch, request.signal);
      if (request.signal.aborted) return;
      release();
      start = result.start;
      span = result.duration;
      setSrc(result.window ? blobUrl(result.window, "audio/wav") : undefined);
      setWaveform(
        result.waveform ? blobUrl(result.waveform, "image/png") : undefined,
      );
      if (!result.window)
        setFailure(
          result.diagnostics.join("; ") || message("audioPreview.unavailable"),
        );
    } catch (error) {
      if (!request.signal.aborted) {
        setSrc(undefined);
        setFailure(failureMessage(error, message("audioPreview.loadFailed")));
      }
    } finally {
      clearTimeout(deadline);
      if (!request.signal.aborted) setBusy(false);
    }
  };
  createEffect(
    on(
      createMemo(() => props.media.audio?.identity ?? props.media.src),
      () => {
        const media = props.media;
        let current = true;
        let detach: (() => void) | undefined;
        onCleanup(() => {
          current = false;
          detach?.();
        });
        abort?.abort();
        element?.pause();
        release();
        setBatch(media.audio?.initialBatch ?? 0);
        setTime(0);
        setNativeDuration(0);
        setWaveform(undefined);
        setWaveformPath(undefined);
        setPlaying(false);
        setFailure("");
        setBusy(false);
        start = 0;
        span = 0;
        resume = false;
        setSrc(undefined);
        if (empty()) return;
        if (media.audio) {
          void detached.then(() => {
            if (current) void load(0, batch(), false);
          });
        } else {
          setSrc(undefined);
          const request = new AbortController();
          abort = request;
          onCleanup(() => request.abort());
          const decode = async () => {
            if (!media.src) return;
            const response = await fetchRequest(media.src, {
              signal: request.signal,
            });
            if (!response.ok)
              throw new Error(`${response.status} ${response.statusText}`);
            const context = new OfflineAudioContext(1, 1, 44100);
            const buffer = await context.decodeAudioData(
              await response.arrayBuffer(),
            );
            if (!current || request.signal.aborted) return;
            const channels = Array.from(
              { length: buffer.numberOfChannels },
              (_, channel) => buffer.getChannelData(channel),
            );
            const peaks = Array.from({ length: 72 }, (_, index) => {
              const from = Math.floor((index * buffer.length) / 72);
              const to = Math.floor(((index + 1) * buffer.length) / 72);
              let peak = 0;
              for (const channel of channels) {
                for (let sample = from; sample < to; sample++)
                  peak = Math.max(peak, Math.abs(channel[sample]!));
              }
              return peak;
            });
            const maximum = Math.max(...peaks, 0.001);
            setWaveformPath(
              peaks
                .map((peak, index) => {
                  const height = (peak / maximum) * 34;
                  return `M${index * 4 + 2} ${36 - height}V${36 + height}`;
                })
                .join(" "),
            );
          };
          if (props.decodeWaveform)
            void decode().catch((error: unknown) => {
              if (current && !request.signal.aborted) {
                element?.pause();
                setFailure(
                  `${message("audioPreview.loadFailed")} ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            });
          const consume = async (): Promise<void> => {
            await detached;
            if (!current) return;
            setSrc(media.src || undefined);
            await new Promise<void>((resolve) => {
              const audio = element!;
              detach = () => {
                const empty =
                  audio.networkState === HTMLMediaElement.NETWORK_EMPTY;
                detached = new Promise<void>((done) => {
                  const reset = () => {
                    audio.removeEventListener("emptied", reset);
                    done();
                    resolve();
                  };
                  if (!empty)
                    audio.addEventListener("emptied", reset, { once: true });
                  // Reset native resource selection before allowing a replacement to attach.
                  audio.pause();
                  setSrc(undefined);
                  audio.removeAttribute("src");
                  audio.load();
                  if (empty) reset();
                });
              };
              setSrc(media.src || undefined);
              setBusy(false);
            });
          };
          void consume().catch((error: unknown) => {
            if (current) {
              setFailure(
                failureMessage(error, message("audioPreview.loadFailed")),
              );
              setBusy(false);
            }
          });
        }
      },
    ),
  );
  const play = async () => {
    try {
      await element?.play();
    } catch {
      setFailure(message("audioPreview.cannotPlay"));
    }
  };
  const ended = () => {
    setPlaying(false);
    active();
    if (props.media.audio) {
      const next = start + Math.min(span, nativeDuration() || span);
      if (duration() > next + 0.01) void load(next, batch(), true);
      else if (loop()) void load(0, batch(), true);
    } else if (loop()) {
      if (element) element.currentTime = 0;
      void play();
    }
  };
  onCleanup(() => {
    abort?.abort();
    element?.pause();
    release();
    queueMicrotask(() => props.onActiveChange?.(false));
  });
  const waveformView = () => (
    <div class="audio-waveform">
      <ProductAudioWaveform
        image={waveform()}
        {...(waveformPath() ? { path: waveformPath()! } : {})}
        value={time()}
        duration={duration()}
        ariaLabel={message("audioPreview.position")}
        showTime={false}
        interactive={props.interactive !== false}
        disabled={!canSeek()}
        onImageError={() => setWaveform(undefined)}
        onSeek={seek}
      />
    </div>
  );
  return (
    <div
      class="audio-transport"
      classList={{ interactive: props.interactive !== false }}
      data-row={props.row ? "" : undefined}
      onFocusIn={() => {
        focused = true;
        active();
      }}
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focused = false;
          active();
        }
      }}
    >
      <audio
        ref={element}
        src={src()}
        preload="metadata"
        onError={() => {
          if (src()) setFailure(message("audioPreview.cannotPlay"));
        }}
        onLoadedMetadata={() => {
          setNativeDuration(
            Number.isFinite(element?.duration) ? element!.duration : 0,
          );
          if (element) element.volume = gain();
          if (resume) {
            resume = false;
            void play();
          }
        }}
        onTimeUpdate={() => {
          if (!busy()) setTime(start + (element?.currentTime ?? 0));
        }}
        onPlay={() => {
          setPlaying(true);
          active();
        }}
        onPause={() => {
          setPlaying(false);
          active();
        }}
        onEnded={ended}
      />
      <Show
        when={!empty() && !failure()}
        fallback={
          empty() ? (
            <ProductPanelMessage
              tone="empty"
              message={message("preview.value.nothing")}
            />
          ) : (
            <ProductFieldError>{failure()}</ProductFieldError>
          )
        }
      >
        <Show when={!props.row}>{waveformView()}</Show>
        <div ref={playerRow} class="media-player-row">
          <Show when={props.interactive !== false}>
            <ProductIconButton
              fill="outline"
              label={message(
                playing() ? "audioPreview.pause" : "audioPreview.play",
              )}
              icon={playing() ? Pause : Play}
              pending={busy()}
              disabled={!src() || !!failure()}
              onClick={() => {
                if (playing()) element?.pause();
                else if (element?.ended && props.media.audio)
                  void load(0, batch(), true);
                else void play();
              }}
            />
          </Show>
          <span
            ref={timeLabel}
            class="media-player-time"
            data-whole-time=""
            data-without-room={timeFits() ? undefined : ""}
            data-tooltip-label={timeText()}
          >
            {timeText()}
          </span>
          <Show when={props.row} fallback={<span class="media-player-gap" />}>
            {waveformView()}
          </Show>
          <Show when={props.interactive !== false}>
            <Show when={batches() > 1}>
              <div class="audio-batch-stepper">
                <ProductIconButton
                  fill="outline"
                  label={message("audioPreview.previous")}
                  icon={ChevronLeft}
                  disabled={
                    batch() === 0 || props.media.audio?.canSelectBatch !== true
                  }
                  onClick={() => {
                    setBatch(batch() - 1);
                    void load(0, batch(), false);
                  }}
                />
                <span>
                  {message("audioPreview.batch", {
                    index: batch() + 1,
                    count: batches(),
                  })}
                </span>
                <ProductIconButton
                  fill="outline"
                  label={message("audioPreview.next")}
                  icon={ChevronRight}
                  disabled={
                    batch() + 1 >= batches() ||
                    props.media.audio?.canSelectBatch !== true
                  }
                  onClick={() => {
                    setBatch(batch() + 1);
                    void load(0, batch(), false);
                  }}
                />
              </div>
            </Show>
            <ProductIconButton
              data-toggle=""
              fill="outline"
              label={message("audioPreview.loop")}
              icon={Repeat}
              disabled={!src()}
              aria-pressed={loop()}
              onClick={() => setLoop(!loop())}
            />
            <MediaVolume
              value={gain()}
              disabled={!src()}
              onInput={(value) => {
                setGain(value);
                if (element) element.volume = value;
              }}
            />
          </Show>
        </div>
      </Show>
    </div>
  );
}
