export interface DecodedMediaMetadata {
  readonly width?: number;
  readonly height?: number;
  readonly duration?: number;
}

export function browserMediaKind(
  mediaType: string,
): "picture" | "video" | "sound" | undefined {
  const normalized = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  if (normalized.startsWith("image/")) return "picture";
  if (normalized.startsWith("video/")) return "video";
  if (normalized.startsWith("audio/")) return "sound";
  return undefined;
}

/** Probe optional browser-decoded dimensions and duration for local or fetched media URLs. */
export function inspectMediaMetadata(
  url: string,
  mediaType: string,
  signal: AbortSignal,
): Promise<DecodedMediaMetadata> {
  signal.throwIfAborted();
  const kind = browserMediaKind(mediaType);
  if (!kind)
    return Promise.reject(new Error(`Unsupported media type: ${mediaType}`));
  if (typeof Image === "undefined" || typeof document === "undefined")
    return Promise.resolve({});
  const element =
    kind === "picture"
      ? new Image()
      : document.createElement(kind === "video" ? "video" : "audio");
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (metadata: DecodedMediaMetadata = {}) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(metadata);
    };
    const cancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      element.onload = null;
      if (element instanceof HTMLMediaElement) element.onloadedmetadata = null;
      element.onerror = null;
      element.removeAttribute("src");
      if (element instanceof HTMLMediaElement) element.load();
    };
    const timer = setTimeout(() => finish(), 10_000);
    signal.addEventListener("abort", cancel, { once: true });
    element.onerror = () => finish();
    if (element instanceof HTMLImageElement) {
      element.onload = () =>
        finish(
          element.naturalWidth > 0 && element.naturalHeight > 0
            ? { width: element.naturalWidth, height: element.naturalHeight }
            : {},
        );
    } else {
      element.preload = "metadata";
      element.onloadedmetadata = () =>
        finish({
          ...(element instanceof HTMLVideoElement &&
          element.videoWidth > 0 &&
          element.videoHeight > 0
            ? { width: element.videoWidth, height: element.videoHeight }
            : {}),
          ...(Number.isFinite(element.duration) && element.duration >= 0
            ? { duration: element.duration }
            : {}),
        });
    }
    element.src = url;
  });
}
