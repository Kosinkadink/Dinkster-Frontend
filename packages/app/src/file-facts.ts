import {
  createSignal,
  t,
  type ElaborateOptions,
} from "@dinkster/core";
import { fileFactAnswer } from "./file-fact-answer.js";
import { requestWithDeadline, type DinksterConnection } from "@dinkster/client";
import { assetView, mediaOwner } from "./asset-content.js";
import {
  retainedPageValue,
  type PageReadKey,
} from "@dinkster/ui";
import {
  dataChanged,
  dataRead,
  dataStoreOwner,
  storeKey,
} from "./data-invalidation.js";
import {
  appFailure,
  retainFailureDetail,
  type AppFailure,
} from "./request-failure.js";

type NumericFacts = NonNullable<
  ReturnType<NonNullable<ElaborateOptions["fileFacts"]>>
>;
interface FactsAnswer {
  readonly status: "available";
  readonly previewOnly: boolean;
  readonly facts: NumericFacts;
  readonly failure?: AppFailure;
}
export type FileFactsMode = "file" | "preview" | "video";
interface Entry {
  readonly mode: FileFactsMode;
  readonly controller: AbortController;
  readonly completion: Promise<void>;
  reading: boolean;
  available: boolean;
  hasFacts: boolean;
  failure?: AppFailure;
}

/** The origin store is shared, but each connection fixes a project and principal lifetime. */
export class FileFacts {
  readonly generation = createSignal(0);
  private readonly entries = new Map<string, Entry>();
  private readonly storeOwner: object;
  private active = false;
  private availabilityRead: AbortController | undefined;
  private availabilityRequested = false;
  private readonly confirmedAvailable = new Set<string>();

  constructor(
    private readonly fetchMetadata: (
      digest: string,
      signal: AbortSignal,
      videoPreview: boolean,
    ) => Promise<unknown>,
    private readonly connection?: DinksterConnection,
  ) {
    this.storeOwner =
      connection === undefined ? this : dataStoreOwner(connection);
  }

  private params(digest: string): readonly string[] {
    return this.connection ? [mediaOwner(this.connection), digest] : [digest];
  }

  private keyFor(digest: string): PageReadKey {
    return { owner: this.storeOwner, key: storeKey("file-facts", ...this.params(digest)) };
  }

  private stored(digest: string): FactsAnswer | undefined {
    if (this.connection && !assetView(this.connection, digest)) return undefined;
    return retainedPageValue<FactsAnswer>({ retained: this.keyFor(digest) });
  }

  /** Elaboration only reads; the host schedules requests separately. */
  readonly read: NonNullable<ElaborateOptions["fileFacts"]> = (digest) => {
    const entry = this.entries.get(digest);
    if (!this.active || !entry?.available || !entry.hasFacts) return;
    const answer = this.stored(digest);
    return answer?.previewOnly ? undefined : answer?.facts;
  };

  /** Display may keep immutable content facts; execution uses read and snapshot. */
  readonly displayRead: NonNullable<ElaborateOptions["fileFacts"]> = (digest) => {
    const answer = this.stored(digest);
    if (!answer?.previewOnly) return answer?.facts;
    // Never let a display formula infer a decoded count from duration * fps.
    const { duration: _duration, frames: _frames, ...picture } = answer.facts;
    return this.isReading(digest) ? { ...picture, pending: ["frames"] } : picture;
  };

  async picture(digest: string, mode: FileFactsMode): Promise<NumericFacts | undefined> {
    if (mode !== "preview") {
      await this.ensure(digest, mode);
      return this.read(digest);
    }
    return this.videoPreview(digest);
  }

  async videoPreview(digest: string): Promise<NumericFacts | undefined> {
    const entry = this.entries.get(digest);
    if (!entry || entry.mode === "preview") await this.ensure(digest, "preview");
    return this.active ? this.stored(digest)?.facts : undefined;
  }

  snapshot(): NonNullable<ElaborateOptions["fileFacts"]> {
    const principal = this.connection?.assetAuthority.principalSignal;
    const facts = new Map(
      this.active
        ? [...this.entries.keys()].map((digest) => [digest, this.read(digest)])
        : [],
    );
    return (digest) => principal?.aborted ? undefined : facts.get(digest);
  }

  reason(digest: string): string | undefined {
    const failure = this.failure(digest);
    return failure === undefined ? undefined : t(failure.key, failure.params);
  }

  failure(digest: string): AppFailure | undefined {
    if (!this.active) return undefined;
    const entry = this.entries.get(digest);
    if (entry === undefined) return undefined;
    if (!entry.hasFacts) return entry.failure;
    return this.stored(digest)?.failure;
  }

  isReading(digest: string): boolean {
    return this.active && this.entries.get(digest)?.reading === true;
  }

  /** Retry only this file; concurrent requests still share the same read. */
  retry(digest: string): Promise<void> {
    const previous = this.entries.get(digest);
    if (previous && !previous.reading) this.invalidate(digest, previous);
    return this.ensure(digest, previous?.mode);
  }

  private invalidate(digest: string, previous: Entry): void {
    previous.controller.abort();
    this.entries.delete(digest);
    dataChanged(this.storeOwner, ["file-facts"], { params: this.params(digest), notify: false });
  }

  ensure(digest: string, mode: FileFactsMode = "file"): Promise<void> {
    if (!this.active) return Promise.resolve();
    // Keep a cheap picture available even if an exact consumer mounts first.
    if (mode === "video" && !this.entries.has(digest)) void this.ensure(digest, "preview");
    const previous = this.entries.get(digest);
    if (previous?.mode === "preview" && mode !== "preview") {
      if (previous.reading) return previous.completion.then(() => {
        if (this.entries.get(digest) === previous) return this.ensure(digest, mode);
        return this.entries.get(digest)?.completion;
      });
      if (this.failure(digest)?.retryable === false) return previous.completion;
      this.invalidate(digest, previous);
      mode = "video";
    } else if (previous !== undefined) return previous.completion;
    const controller = new AbortController();
    const params = this.params(digest);
    const view = this.connection && assetView(this.connection, digest);
    view?.signal.addEventListener("abort", () => {
      controller.abort();
      this.entries.delete(digest);
      this.confirmedAvailable.delete(digest);
      dataChanged(this.storeOwner, ["file-facts"], {
        params, dropValues: true, notify: false,
      });
      this.generation.update(value => value + 1);
    }, { once: true, signal: controller.signal });
    // Publish the entry before the transport can complete or another consumer asks.
    const entry: Entry = {
      mode,
      controller,
      reading: true,
      available: true,
      hasFacts: false,
      completion: Promise.resolve().then(async () => {
        if (controller.signal.aborted) return;
        try {
          await dataRead<FactsAnswer>(
            this.storeOwner,
            "file-facts",
            params,
            async () => {
              // Only a demanded exact count can require decoding the entire movie.
              const payload = mode === "video"
                ? await this.fetchMetadata(digest, AbortSignal.any([
                    controller.signal, AbortSignal.timeout(30 * 60_000),
                  ]), false)
                : await requestWithDeadline(
                    (signal) => this.fetchMetadata(digest, signal, mode === "preview"),
                    undefined,
                    controller.signal,
                  );
              controller.signal.throwIfAborted();
              const { source, facts } = fileFactAnswer(digest, payload);
              if (mode !== "preview" && source["previewOnly"]) throw new Error("Expected exact file facts");
              retainFailureDetail(source["factsError"]);
              const params = source["factsErrorParams"];
              const degrees =
                typeof params === "object" && params !== null && !Array.isArray(params)
                  ? (params as Record<string, unknown>)["degrees"]
                  : undefined;
              const failure: AppFailure | undefined =
                source["factsErrorCode"] === "unsupported_rotation" &&
                typeof degrees === "number" && Number.isFinite(degrees)
                  ? {
                      key: "request.fileRotationUnsupported",
                      params: { degrees },
                      retryable: false,
                    }
                  : source["factsErrorCode"] !== undefined || source["factsError"]
                    ? { key: "request.fileFactsFailed", retryable: false }
                    : undefined;
              return {
                status: "available",
                previewOnly: mode === "preview",
                facts: Object.freeze(facts),
                ...(failure === undefined ? {} : { failure }),
              };
            },
            { versioned: true, live: false },
          )();
          if (this.entries.get(digest) !== entry || controller.signal.aborted)
            return;
          entry.hasFacts = true;
        } catch (error) {
          if (controller.signal.aborted || this.entries.get(digest) !== entry)
            return;
          const { cause: _cause, ...failure } = appFailure(
            error,
            "request.fileReadFailed",
          );
          entry.failure = failure;
        }
        if (this.entries.get(digest) === entry) {
          entry.reading = false;
          this.generation.update((value) => value + 1);
        }
      }),
    };
    this.entries.set(digest, entry);
    this.generation.update((value) => value + 1);
    return entry.completion;
  }

  /** Mount changes retire permission to execute, not facts about immutable content. */
  recheckAvailability(
    check: (
      digests: readonly string[],
      signal: AbortSignal,
    ) => Promise<readonly string[]>,
  ): Promise<void> {
    this.confirmedAvailable.clear();
    this.availabilityRead?.abort();
    this.availabilityRead = undefined;
    for (const [digest, entry] of this.entries) {
      if (entry.reading) {
        entry.controller.abort();
        this.entries.delete(digest);
      } else entry.available = false;
    }
    this.generation.update((value) => value + 1);
    return this.retryAvailable(check);
  }

  /** Scan answers restore held facts or retry unknown metadata after confirming bytes. */
  async retryAvailable(
    check: (
      digests: readonly string[],
      signal: AbortSignal,
    ) => Promise<readonly string[]>,
  ): Promise<void> {
    if (!this.active) return;
    if (this.availabilityRead !== undefined) {
      this.availabilityRequested = true;
      return;
    }
    this.availabilityRequested = false;
    const candidates = new Map(
      [...this.entries].filter(
        ([digest, entry]) => (!entry.hasFacts || !entry.available) && !entry.reading && !this.confirmedAvailable.has(digest),
      ),
    );
    if (candidates.size === 0) return;
    const controller = new AbortController();
    this.availabilityRead = controller;
    try {
      const available = await requestWithDeadline(
        (signal) => check([...candidates.keys()], signal),
        undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const confirmed = new Set(
        available.filter(
          (digest) =>
            candidates.has(digest) &&
            this.entries.get(digest) === candidates.get(digest),
        ),
      );
      let restored = false;
      for (const digest of confirmed) {
        // Readable bytes with failed metadata do not become a new file on every scan tick.
        this.confirmedAvailable.add(digest);
        const entry = candidates.get(digest)!;
        if (!entry.available && entry.hasFacts) {
          entry.available = true;
          restored = true;
        }
      }
      this.retryUnknown(confirmed);
      if (restored) this.generation.update((value) => value + 1);
    } catch {
      // An unanswered availability check does not replace the last metadata answer.
    } finally {
      if (this.availabilityRead === controller) {
        this.availabilityRead = undefined;
        if (this.availabilityRequested) await this.retryAvailable(check);
      }
    }
  }

  /** New files can satisfy failed reads without changing facts for immutable content. */
  retryUnknown(digests?: ReadonlySet<string>): boolean {
    let changed = false;
    for (const [digest, entry] of this.entries) {
      if (digests !== undefined && !digests.has(digest)) continue;
      if (entry.hasFacts || entry.reading) continue;
      entry.controller.abort();
      this.entries.delete(digest);
      changed = true;
    }
    if (changed) {
      this.generation.update((value) => value + 1);
    }
    return changed;
  }

  /** A connection gap pauses execution reads, not immutable facts already answered. */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.confirmedAvailable.clear();
    this.availabilityRead?.abort();
    this.availabilityRead = undefined;
    for (const [digest, entry] of this.entries) {
      if (entry.hasFacts && !entry.reading) continue;
      entry.controller.abort();
      this.entries.delete(digest);
    }
    this.generation.update((value) => value + 1);
  }

  /** Authority changes retire answers; display may retain the previous content facts. */
  reset(active = this.active, retainDisplay = false): void {
    this.active = active;
    this.confirmedAvailable.clear();
    this.availabilityRead?.abort();
    this.availabilityRead = undefined;
    for (const entry of this.entries.values()) entry.controller.abort();
    this.entries.clear();
    dataChanged(
      this.storeOwner,
      ["file-facts"],
      { dropValues: !retainDisplay, notify: false },
    );
    this.generation.update((value) => value + 1);
  }
}
