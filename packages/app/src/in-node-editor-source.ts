import {
  asNodeId,
  asPortId,
  occurrencesForView,
  occurrenceWalker,
  type CompanionSource,
  type Json,
  type OccurrencePlace,
} from "@dinkster/core";
import type { DinksterValuesClient, ValuePeekResult, ValueQuery } from "@dinkster/client";
import { isCurveValue } from "@dinkster/widgets";
import { viewInstancePath, type AppState, type Tab } from "./app-state.js";
import { inspectMediaMetadata } from "./media-metadata.js";
import { liveExactnessFor, type LiveRecipeResult } from "./companion-display.js";
import { editableRegions } from "./edited-regions.js";
import type { MediaPictureSource } from "./InNodeMediaSpaces.js";
import { coversVideoTimeline, videoTiming, type VideoInspection } from "./video-preview.js";
import { sameExecutionDocument } from "./workflow-view-worker.js";

/** An editor's input on one node, in the occurrence of its graph the node is drawn in. */
export type EditorInputAddress = OccurrencePlace & {
  readonly nodeId: string;
  readonly inputId: string;
};

export interface ProducerValue {
  readonly values: DinksterValuesClient;
  readonly query: ValueQuery;
  readonly current: () => boolean;
}

/**
 * The one runtime value a producer gave in the tab's finished run, when that
 * run matches the document; the producer's own occurrence picks its runtime
 * node, wherever the reader is drawn.
 */
export function producerValue(
  app: EditorSourceApp,
  tab: Tab,
  source: Extract<CompanionSource, { kind: "producer" }>,
  at: OccurrencePlace,
  signal?: AbortSignal,
  compare: () => LiveRecipeResult | undefined = () => app.compilePreviews.compileTabCached(tab),
): ProducerValue | undefined {
  const backend = app.backendForTab(tab);
  const execution = app.executionForTab(tab);
  const path = viewInstancePath(tab);
  if (
    backend.protocol !== "dinkster" ||
    execution?.status !== "completed" ||
    !execution.artifact ||
    !path ||
    execution.ref.connection !== backend.id ||
    execution.artifact.snapshot.lineage !== tab.store.doc.lineage
  )
    return undefined;
  const ids =
    occurrencesForView({
      instancePath: source.instancePath ?? at.instancePath,
      runtimeIds: new Set([
        ...Object.keys(execution.nodes),
        ...Object.keys(execution.outputs),
      ]),
      toSource: execution.artifact.provenance.toSource,
    }).own.get(asNodeId(source.node)) ?? [];
  const runtimeId = ids.length === 1 ? ids[0] : undefined;
  // A partial run cannot supply facts for a producer outside its closure.
  if (!runtimeId) return undefined;
  const compiled = compare();
  if (
    !compiled?.ok ||
    compiled.artifact.connection !== backend.id ||
    liveExactnessFor(compiled.artifact, execution.artifact)?.(runtimeId) !==
      true
  )
    return undefined;
  const values = backend.connection.values();
  const document = tab.store.doc;
  const current = () =>
    signal?.aborted !== true &&
    sameExecutionDocument(tab.store.doc, document) &&
    app.backendForTab(tab).connection === backend.connection &&
    backend.connection.values() === values &&
    app.executionForTab(tab)?.key === execution.key &&
    viewInstancePath(tab)?.length === path.length &&
    viewInstancePath(tab)?.every((id, index) => id === path[index]) === true;
  return {
    values,
    current,
    query: {
      jobId: execution.ref.prompt,
      nodeId: runtimeId,
      outputId:
        execution.artifact.provenance.outputAliases?.[runtimeId]?.[
          source.output
        ] ?? source.output,
    },
  };
}

/** What reading an input's source needs from the app. */
type EditorSourceApp = Pick<
  AppState,
  "registryForTab" | "backendForTab" | "executionForTab" | "compilePreviews"
>;

/** A wired input's literal, or one exact runtime occurrence that can be read. */
export function editorInputSource(
  app: EditorSourceApp,
  tab: Tab,
  at: EditorInputAddress,
  signal?: AbortSignal,
  compare: () => LiveRecipeResult | undefined = () => app.compilePreviews.compileTabCached(tab),
):
  | { readonly kind: "literal"; readonly value: Json }
  | ({ readonly kind: "producer" } & ProducerValue)
  | undefined {
  const resolve = app.registryForTab(tab)?.resolve;
  if (resolve === undefined) return undefined;
  const source = occurrenceWalker(tab.store.doc, resolve).sourceOf({
    ...at,
    endpoint: { node: asNodeId(at.nodeId), tap: asPortId(at.inputId) },
  });
  if (source?.kind === "literal") return source;
  if (source?.kind !== "producer") return undefined;
  const value = producerValue(app, tab, source, at, signal, compare);
  return value === undefined ? undefined : { kind: "producer", ...value };
}

/** Structured CURVE outputs have a bounded rendition, not an inline scalar summary. */
export async function readEditorCurve(
  app: AppState,
  tab: Tab,
  at: EditorInputAddress,
  signal: AbortSignal,
): Promise<Json | undefined> {
  const source = editorInputSource(app, tab, at, signal);
  if (source?.kind === "literal")
    return isCurveValue(source.value) ? source.value : undefined;
  if (source === undefined) return undefined;
  const { values, query, current } = source;
  const peek = await values.peek(query, { signal });
  if (!current() || !peek.available || peek.descriptor.typeId !== "CURVE")
    return undefined;
  const info = peek.renditions.find(
    (entry) =>
      entry.kind === "curve-points" && entry.mime === "application/json",
  );
  if (!info) return undefined;
  return values.read(query, peek.descriptor, async () => {
    const result = await values.rendition(query, info.kind, {
      signal,
      descriptor: peek.descriptor,
      ...(info.version === undefined ? {} : { rendererVersion: info.version }),
    });
    if (
      !current() ||
      !result.available ||
      result.mime !== info.mime ||
      result.fingerprint !== peek.descriptor.fingerprint ||
      result.bytes.byteLength > 1024 * 1024
    )
      return undefined;
    const value: unknown = JSON.parse(new TextDecoder().decode(result.bytes));
    return isCurveValue(value) ? (value as unknown as Json) : undefined;
  });
}

/** The lossless regions rendition, not the boxes-only preview that omits masks. */
export async function readEditorRegions(
  app: AppState,
  tab: Tab,
  at: EditorInputAddress,
  signal: AbortSignal,
): Promise<Json | undefined> {
  const source = editorInputSource(app, tab, at, signal);
  if (source?.kind === "literal") return source.value;
  if (source === undefined) return undefined;
  const { values, query, current } = source;
  const peek = await values.peek(query, { signal });
  if (
    !current() ||
    !peek.available ||
    !["REGION", "ARRAY", "STRING"].includes(peek.descriptor.typeId)
  )
    return undefined;
  const text = peek.descriptor.typeId === "STRING";
  const kind = text
    ? "text"
    : peek.descriptor.typeId === "REGION"
      ? "regions"
      : "json";
  const info = peek.renditions.find(
    (entry) =>
      entry.kind === kind &&
      entry.mime === (text ? "text/plain" : "application/json"),
  );
  if (!info) return undefined;
  return values.read(query, peek.descriptor, async () => {
    const result = await values.rendition(query, info.kind, {
      signal,
      descriptor: peek.descriptor,
      ...(info.version === undefined ? {} : { rendererVersion: info.version }),
    });
    if (
      !current() ||
      !result.available ||
      result.mime !== info.mime ||
      result.fingerprint !== peek.descriptor.fingerprint
    )
      return undefined;
    const decoded = new TextDecoder().decode(result.bytes);
    const value = text ? decoded : (JSON.parse(decoded) as Json);
    return peek.descriptor.typeId !== "REGION" ||
      editableRegions(value) !== undefined
      ? value
      : undefined;
  });
}

/** Decoded frame selectors do not require a browser-playable MP4. */
export function editorVideoInspection(
  { values, query, current }: ProducerValue,
  peek: Extract<ValuePeekResult, { available: true }>,
): VideoInspection {
  const frameInfo = (kind: string) => peek.renditions.find(
    (entry) => entry.kind === kind && entry.parameters?.includes("frame") && entry.mime === "image/png",
  );
  return {
    ...videoTiming(peek.descriptor.meta),
    index: 0,
    count: 1,
    canSelectFrame: frameInfo("frame") !== undefined,
    request: async (kind, options, sourceQuality) => {
      const info = frameInfo(sourceQuality ? "source-frame" : "frame");
      if (!current() || kind !== "frame" || info === undefined)
        return {
          available: false as const,
          status: 406,
          reason: "unadvertised-rendition",
          error: "Incoming frame is unavailable",
        };
      const result = await values.rendition(query, info.kind, {
        ...options,
        descriptor: peek.descriptor,
        ...(info.version === undefined ? {} : { rendererVersion: info.version }),
      });
      if (!current() || (result.available && result.fingerprint !== peek.descriptor.fingerprint))
        return {
          available: false as const,
          status: 409,
          reason: "stale-value",
          error: "Incoming frame is out of date",
        };
      return result;
    },
    select: async () => {
      throw new Error("An editor has one incoming video");
    },
  };
}

/** A matching run's incoming pixels, not the editor node's cropped result. */
export async function openEditorPicture(
  app: AppState,
  tab: Tab,
  at: EditorInputAddress,
  signal: AbortSignal,
): Promise<MediaPictureSource | undefined> {
  const execution = app.executionForTab(tab);
  if (!execution?.artifact) return undefined;
  const scope = execution.artifact.scope;
  const source = editorInputSource(app, tab, at, signal, () =>
    app.compileTab(tab, scope),
  );
  if (source?.kind !== "producer") return undefined;
  const { values, query, current } = source;
  const peek = await values.peek(query, { signal });
  if (
    !current() ||
    !peek.available ||
    !["IMAGE", "MASK", "VIDEO"].includes(peek.descriptor.typeId)
  )
    return undefined;
  const video = peek.descriptor.typeId === "VIDEO";
  const facts = video ? editorVideoInspection(source, peek) : undefined;
  const playable = peek.renditions.find(
    (entry) => entry.kind === "preview" && entry.mime === "video/mp4",
  );
  if (video && playable && facts?.duration && (facts.fps || facts.frameCount)) {
    const { duration } = facts;
    // A temporal edit can retain timestamps without promising a constant rate.
    // Use its average only for playback; inspection still owns exact frame times.
    const fps = facts.fps ?? facts.frameCount! / duration;
    const picture = await values.read(query, peek.descriptor, async () => {
      const result = await values.rendition(query, playable.kind, {
        signal,
        descriptor: peek.descriptor,
        ...(playable.version === undefined
          ? {}
          : { rendererVersion: playable.version }),
      });
      if (
        !current() ||
        !result.available ||
        result.mime !== playable.mime ||
        result.fingerprint !== peek.descriptor.fingerprint ||
        result.bytes.byteLength >
          Math.min(playable.limits?.["maxBytes"] ?? Infinity, 32 * 1024 * 1024)
      )
        return undefined;
      const src = URL.createObjectURL(
        new Blob([result.bytes], { type: result.mime }),
      );
      let retained = false;
      try {
        const decoded = await inspectMediaMetadata(src, result.mime, signal);
        // A bounded rendition must cover the incoming timeline, not only its first window.
        if (
          !current() ||
          !decoded.width ||
          !decoded.height ||
          decoded.duration === undefined ||
          !coversVideoTimeline(decoded.duration, duration, fps)
        )
          return undefined;
        const width = facts.width ?? decoded.width,
          height = facts.height ?? decoded.height;
        retained = true;
        signal.addEventListener("abort", () => URL.revokeObjectURL(src), {
          once: true,
        });
        return {
          src,
          thumbnailSource: JSON.stringify([result.fingerprint, playable.kind, playable.version]),
          video: true,
          sourceFps: fps,
          duration,
          count: facts.frameCount,
          inspection: facts,
          media: {
            width,
            height,
            box: { x: 0, y: 0, width: decoded.width, height: decoded.height },
            frames: undefined,
            fps: facts.fps,
          },
        } satisfies MediaPictureSource;
      } finally {
        if (!retained) URL.revokeObjectURL(src);
      }
    });
    if (!current()) return undefined;
    if (picture) return picture;
  }
  const info = peek.renditions.find(
    (entry) =>
      entry.kind === (video ? "frame" : "png") && entry.mime === "image/png",
  );
  if (!info) return undefined;
  const picture = await values.read(query, peek.descriptor, async () => {
    const result = await values.rendition(query, info.kind, {
      signal,
      descriptor: peek.descriptor,
      ...(video
        ? { frame: 0 }
        : info.parameters?.includes("batch")
          ? { batch: 0 }
          : {}),
      ...(info.version === undefined ? {} : { rendererVersion: info.version }),
    });
    if (
      !current() ||
      !result.available ||
      result.mime !== info.mime ||
      result.fingerprint !== peek.descriptor.fingerprint ||
      result.bytes.byteLength > 64 * 1024 * 1024
    )
      return undefined;
    const blob = new Blob([result.bytes], { type: result.mime });
    const bitmap = await createImageBitmap(blob);
    try {
      if (!current()) return undefined;
      const width = facts?.width ?? bitmap.width,
        height = facts?.height ?? bitmap.height;
      return {
        blob,
        media: {
          width,
          height,
          box: { x: 0, y: 0, width: bitmap.width, height: bitmap.height },
          frames: undefined,
          fps: undefined,
        },
      };
    } finally {
      bitmap.close();
    }
  });
  if (!current() || !picture) return undefined;
  const src = URL.createObjectURL(picture.blob);
  signal.addEventListener("abort", () => URL.revokeObjectURL(src), {
    once: true,
  });
  return { src, video, still: true, media: picture.media };
}
