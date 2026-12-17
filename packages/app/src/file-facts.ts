import {
  createSignal,
  t,
  type ElaborateOptions,
  type FileFactName,
} from "@dinkster/core";
import { requestWithDeadline } from "@dinkster/client";
import {
  retainedPageValue,
  type PageReadKey,
} from "@dinkster/ui";
import {
  dataChanged,
  dataRead,
  dataStoreOwner,
  storeKey,
  type StoreTarget,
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
  readonly facts: NumericFacts;
  readonly failure?: AppFailure;
}
interface Entry {
  readonly controller: AbortController;
  readonly completion: Promise<void>;
  reading: boolean;
  available: boolean;
  hasFacts: boolean;
  failure?: AppFailure;
}

/** Authorized answers belong to one backend and one explicit asset scope. */
export class FileFacts {
  readonly generation = createSignal(0);
  private readonly entries = new Map<string, Entry>();
  private readonly storeOwner: object;
  private active = false;
  private availabilityRead: AbortController | undefined;
  private availabilityRequested = false;

  constructor(
    private readonly fetchMetadata: (
      digest: string,
      signal: AbortSignal,
    ) => Promise<unknown>,
    storeTarget?: StoreTarget,
  ) {
    this.storeOwner =
      storeTarget === undefined ? this : dataStoreOwner(storeTarget);
  }

  private keyFor(digest: string): PageReadKey {
    return { owner: this.storeOwner, key: storeKey("file-facts", digest) };
  }

  private stored(digest: string): FactsAnswer | undefined {
    return retainedPageValue<FactsAnswer>({ retained: this.keyFor(digest) });
  }

  /** Elaboration only reads; the host schedules requests separately. */
  readonly read: NonNullable<ElaborateOptions["fileFacts"]> = (digest) => {
    const entry = this.entries.get(digest);
    return this.active && entry?.available && entry.hasFacts
      ? this.stored(digest)?.facts
      : undefined;
  };

  /** Display may keep immutable content facts; execution uses read and snapshot. */
  readonly displayRead: NonNullable<ElaborateOptions["fileFacts"]> = (digest) =>
    this.read(digest) ?? this.stored(digest)?.facts;

  snapshot(): NonNullable<ElaborateOptions["fileFacts"]> {
    const facts = new Map(
      this.active
        ? [...this.entries].map(([digest, entry]) => [
            digest,
            entry.available && entry.hasFacts
              ? this.stored(digest)?.facts
              : undefined,
          ])
        : [],
    );
    return (digest) => facts.get(digest);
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
    if (previous === undefined || !previous.reading) {
      previous?.controller.abort();
      this.entries.delete(digest);
      dataChanged(this.storeOwner, ["file-facts"], {
        params: [digest],
        notify: false,
      });
    }
    return this.ensure(digest);
  }

  ensure(digest: string): Promise<void> {
    if (!this.active) return Promise.resolve();
    const previous = this.entries.get(digest);
    if (previous !== undefined) return previous.completion;
    const controller = new AbortController();
    // Publish the entry before the transport can complete or another consumer asks.
    const entry: Entry = {
      controller,
      reading: true,
      available: true,
      hasFacts: false,
      completion: Promise.resolve().then(async () => {
        try {
          await dataRead<FactsAnswer>(
            this.storeOwner,
            "file-facts",
            [digest],
            async () => {
              const payload = await requestWithDeadline(
                (signal) => this.fetchMetadata(digest, signal),
                undefined,
                controller.signal,
              );
              controller.signal.throwIfAborted();
              if (payload === undefined)
                throw new Error("The engine could not read this file.");
              if (
                typeof payload !== "object" ||
                payload === null ||
                Array.isArray(payload)
              )
                throw new Error("The engine returned invalid file facts.");
              const envelope = payload as Record<string, unknown>;
              const metadata = envelope["metadata"];
              if (
                envelope["digest"] !== digest ||
                typeof metadata !== "object" ||
                metadata === null ||
                Array.isArray(metadata)
              ) {
                throw new Error("The engine returned invalid file facts.");
              }
              const source = metadata as Record<string, unknown>;
              const raw = source["facts"];
              const facts: Partial<Record<FileFactName, number>> = {};
              if (raw !== undefined) {
                if (
                  typeof raw !== "object" ||
                  raw === null ||
                  Array.isArray(raw)
                )
                  throw new Error("The engine returned invalid file facts.");
                for (const key of [
                  "width",
                  "height",
                  "frames",
                  "fps",
                  "duration",
                  "tickRate",
                  "startTime",
                  "unevenFrames",
                ] as const) {
                  const value = (raw as Record<string, unknown>)[key];
                  if (value === undefined) continue;
                  if (
                    typeof value !== "number" ||
                    !Number.isFinite(value) ||
                    (value < 0 && key !== "startTime") ||
                    ((key === "width" ||
                      key === "height" ||
                      key === "frames" ||
                      key === "unevenFrames") &&
                      !Number.isSafeInteger(value))
                  ) {
                    throw new Error("The engine returned invalid file facts.");
                  }
                  facts[key] = value;
                }
              }
              if (
                source["factsError"] !== undefined &&
                typeof source["factsError"] !== "string"
              )
                throw new Error("The engine returned invalid file facts.");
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
        ([, entry]) => (!entry.hasFacts || !entry.available) && !entry.reading,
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
