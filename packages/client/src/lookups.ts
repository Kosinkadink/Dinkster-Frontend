/**
 * Calls a node's declared lookups through the host (`POST /api/lookups`).
 *
 * One request serves every node asking the same function with equal typed
 * arguments. An answer is kept until an explicit trigger (Refresh, a changed
 * catalog, a watched asset kind, a run): there is no timer. Each node has at
 * most one request in flight; a node's later request waits for its earlier
 * one. A consumer that stops waiting cancels the call only when nobody else
 * waits for it. Answers are kept per exact arguments, so an answer for old
 * arguments is never shown as the answer for new ones.
 */

import { valueFromWire } from "./pack-functions.js";
import { fetchRequest } from "./request-failure.js";

export const LOOKUPS_PATH = "/api/lookups";
export const LOOKUP_ANSWER_MAX_BYTES = 1024 * 1024;
/** Guards against a connection that never answers; the host bounds the call itself. */
const LOOKUP_NETWORK_LIMIT_MS = 120_000;

export interface LookupCall {
  /** A node type that declares the lookup; the host checks it does. */
  readonly nodeType: string;
  /** The node occurrence asking, for one request in flight per node. */
  readonly node: string;
  /** The lookup's wire name, as declared. */
  readonly function: string;
  /** Typed arguments as JSON values (a whole number past 2^53 may be a bigint). */
  readonly args: readonly unknown[];
  /** Formula arguments retain bigint integers and number decimals, unlike ordinary JSON callers. */
  readonly typedArgs?: true;
}

export type LookupFailure =
  | "failed"
  | "timeout"
  | "wrong-shape"
  | "invalid-arguments"
  | "unknown"
  | "file-unchecked"
  | "offline";

export type LookupEntry =
  | { readonly state: "loading"; readonly answer?: unknown }
  | { readonly state: "ready"; readonly answer: unknown }
  | {
      readonly state: "stale";
      readonly answer: unknown;
      readonly reason: LookupFailure;
    }
  | { readonly state: "unavailable"; readonly reason: LookupFailure }
  | { readonly state: "paused"; readonly answer?: unknown };

export type LookupResult =
  | { readonly state: "ready"; readonly value: unknown }
  | { readonly state: "failed"; readonly reason: LookupFailure }
  | { readonly state: "paused" };

export interface LookupPartition {
  readonly backend: string;
  /** The host's schema epoch the editor holds; undefined until it holds one. */
  readonly epoch: number | undefined;
  readonly principal: number;
}

/** Whose budget a new call counts against: the user's editing or a button press. */
export type LookupAsker = "edit" | "press";

export interface LookupRequestOptions {
  readonly signal?: AbortSignal;
  /** Ask again even when a current answer is kept (the list's Refresh). */
  readonly refresh?: boolean;
  /** Default `edit`. A call already under way is shared whoever asked for it. */
  readonly askedBy?: LookupAsker;
  /**
   * Whether an answer fits where it is used. One that does not is a wrong
   * shape: the answer kept for these arguments stays, marked stale.
   */
  readonly accept?: (answer: unknown) => boolean;
}

export interface LookupClient {
  /** The current answer for these arguments, asking the host when there is none. */
  request(
    call: LookupCall,
    options?: LookupRequestOptions,
  ): Promise<LookupEntry>;
  /**
   * For button steps, counted against the press budget. A current ready answer
   * serves without a call; otherwise (missing, old, stale, unavailable or
   * paused) it calls once. A stale answer is a failure, and `options` answers
   * are shape checked.
   */
  resolve(
    call: LookupCall,
    use: "options" | "value",
    options: { readonly signal: AbortSignal },
  ): Promise<LookupResult>;
  /** What to show for these arguments now, without asking. */
  entry(
    call: Pick<LookupCall, "function" | "args" | "typedArgs">,
  ): LookupEntry | undefined;
  /** Read held answers as they are now, even after later requests settle. */
  snapshot(): LookupClient["entry"];
  /** Captured held answers keyed by lookupArgsJson([function, args], typedArgs), for worker inputs. */
  snapshotEntries(): ReadonlyMap<string, LookupEntry>;
  /** Whether a kept answer was made old by a trigger and should be asked for again. */
  isOld(call: Pick<LookupCall, "function" | "args" | "typedArgs">): boolean;
  subscribe(listener: () => void): () => void;
  /** Make the kept answers of these functions (all when absent) old. */
  invalidate(functions?: readonly string[]): void;
  /**
   * The host's files changed, so a file a call waited to have checked may be
   * checked now: those calls are asked again when next shown.
   */
  filesChanged(): void;
  /**
   * A run got `value` from these arguments. When the kept answer differs,
   * that one call is old and is asked again when next shown.
   */
  answerRecorded(
    call: Pick<LookupCall, "function" | "args" | "typedArgs">,
    value: unknown,
  ): void;
  /** A different backend, catalog or user: drop every answer and call. */
  setPartition(partition: LookupPartition): void;
  dispose(): void;
}

export interface LookupClientConfig {
  /** HTTP base, no trailing slash. '' = same origin. */
  readonly baseUrl: string;
  readonly fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}

const FAILURE_CODES: Readonly<Record<string, LookupFailure>> = {
  "lookup-failed": "failed",
  "lookup-timeout": "timeout",
  "lookup-wrong-shape": "wrong-shape",
  "lookup-invalid-arguments": "invalid-arguments",
  "lookup-unknown": "unknown",
  "lookup-file-unchecked": "file-unchecked",
};

class LookupFault extends Error {
  constructor(readonly reason: LookupFailure) {
    super(reason);
  }
}
class Paused extends Error {}
class Superseded extends Error {}

interface Inflight {
  readonly controller: AbortController;
  /** What was shown before, restored when every waiter leaves. */
  readonly before: LookupEntry | undefined;
  readonly promise: Promise<LookupEntry>;
  waiters: number;
}

interface Kept {
  state: LookupEntry;
  /** The last ready answer for exactly these arguments. */
  answer?: { readonly value: unknown; readonly typed?: unknown };
  old: boolean;
  inflight?: Inflight;
}

/** JSON with exact integer digits and, for formula arguments, explicit integral decimals. */
export function lookupArgsJson(value: unknown, typed = false): string {
  const marks: string[] = [];
  const text = JSON.stringify(value, (_, item: unknown) => {
    if (typeof item === "bigint") marks.push(item.toString());
    else if (typed && typeof item === "number" && Number.isInteger(item)) {
      const digits = Object.is(item, -0) ? "-0" : String(item);
      marks.push(digits.includes("e") ? digits : `${digits}.0`);
    } else if (
      typeof item === "string" &&
      /^\u0000bigint\d+\u0000$/.test(item)
    ) {
      marks.push(JSON.stringify(item));
    } else return item;
    return `\u0000bigint${marks.length - 1}\u0000`;
  });
  return text.replace(
    /"\\u0000bigint(\d+)\\u0000"(?!:)/g,
    (_, index: string) => marks[Number(index)]!,
  );
}

const keyOf = (
  call: Pick<LookupCall, "function" | "args" | "typedArgs">,
): string => lookupArgsJson([call.function, call.args], call.typedArgs);

const isOption = (item: unknown): boolean => {
  if (
    typeof item === "string" ||
    typeof item === "number" ||
    typeof item === "boolean"
  )
    return true;
  if (typeof item !== "object" || item === null || Array.isArray(item))
    return false;
  const value = (item as { value?: unknown }).value;
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
};

/** Whether an answer has the shape of a field's options. */
export const isLookupOptions = (
  answer: unknown,
): answer is readonly unknown[] =>
  Array.isArray(answer) && answer.every(isOption);

const aborted = (): DOMException =>
  new DOMException("lookup request aborted", "AbortError");

export function createLookupClient(config: LookupClientConfig): LookupClient {
  const fetchFn = config.fetchFn ?? fetchRequest;
  let partition: LookupPartition = {
    backend: config.baseUrl,
    epoch: undefined,
    principal: 0,
  };
  let kept = new Map<string, Kept>();
  const nodeQueues = new Map<string, Promise<unknown>>();
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const settle = (entry: Kept, state: LookupEntry): LookupEntry => {
    entry.state = state;
    notify();
    return state;
  };

  const ask = async (
    call: LookupCall,
    askedBy: LookupAsker,
    signal: AbortSignal,
  ): Promise<NonNullable<Kept["answer"]>> => {
    const limit = AbortSignal.timeout(LOOKUP_NETWORK_LIMIT_MS);
    const both = AbortSignal.any([signal, limit]);
    let response: Response;
    try {
      response = await fetchFn(`${config.baseUrl}${LOOKUPS_PATH}`, {
        method: "POST",
        redirect: "error",
        signal: both,
        headers: {
          "content-type": "application/json",
          ...(partition.epoch === undefined
            ? {}
            : { "if-match": String(partition.epoch) }),
        },
        body: lookupArgsJson(
          {
            nodeType: call.nodeType,
            function: call.function,
            args: call.args,
            ...(askedBy === "press" ? { askedBy } : {}),
          },
          call.typedArgs,
        ),
      });
    } catch (error) {
      if (signal.aborted) throw aborted();
      throw new LookupFault(limit.aborted ? "timeout" : "offline");
    }
    if (response.status === 429) throw new Paused();
    if (response.status === 412) throw new Superseded();
    const text = await response.text();
    if (
      new TextEncoder().encode(text).length >
      2 * LOOKUP_ANSWER_MAX_BYTES + 64
    )
      throw new LookupFault("wrong-shape");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new LookupFault(response.ok ? "wrong-shape" : "failed");
    }
    if (!response.ok) {
      const code = (body as { error?: unknown } | null)?.error;
      throw new LookupFault(
        typeof code === "string" ? (FAILURE_CODES[code] ?? "failed") : "failed",
      );
    }
    if (typeof body !== "object" || body === null || !("answer" in body))
      throw new LookupFault("wrong-shape");
    for (const value of [
      body.answer,
      ...("typedAnswer" in body ? [body.typedAnswer] : []),
    ]) {
      if (
        new TextEncoder().encode(JSON.stringify(value)).length >
        LOOKUP_ANSWER_MAX_BYTES
      )
        throw new LookupFault("wrong-shape");
    }
    return {
      value: body.answer,
      ...("typedAnswer" in body
        ? { typed: valueFromWire(body.typedAnswer) }
        : {}),
    };
  };

  const start = (
    entry: Kept,
    call: LookupCall,
    askedBy: LookupAsker,
    accept?: (answer: unknown) => boolean,
  ): Inflight => {
    const controller = new AbortController();
    const owner = kept;
    const before =
      entry.answer || entry.state.state !== "loading" ? entry.state : undefined;
    entry.state = entry.answer
      ? { state: "loading", answer: entry.answer.value }
      : { state: "loading" };
    const previous = nodeQueues.get(call.node) ?? Promise.resolve();
    const run = async (): Promise<LookupEntry> => {
      await previous.catch(() => undefined);
      if (controller.signal.aborted) throw aborted();
      try {
        const answer = await ask(call, askedBy, controller.signal);
        if (kept !== owner) throw aborted();
        if (accept !== undefined && !accept(answer.value))
          throw new LookupFault("wrong-shape");
        entry.answer = answer;
        entry.old = false;
        return settle(entry, { state: "ready", answer: answer.value });
      } catch (error) {
        if (controller.signal.aborted || kept !== owner) throw aborted();
        if (error instanceof Paused) {
          return settle(
            entry,
            entry.answer
              ? { state: "paused", answer: entry.answer.value }
              : { state: "paused" },
          );
        }
        // The host moved to a newer catalog: wait, without asking again, for
        // the editor to fetch it, which starts a new partition.
        if (error instanceof Superseded)
          return settle(entry, { state: "loading" });
        entry.old = false;
        const reason = error instanceof LookupFault ? error.reason : "failed";
        return settle(
          entry,
          entry.answer
            ? { state: "stale", answer: entry.answer.value, reason }
            : { state: "unavailable", reason },
        );
      } finally {
        if (entry.inflight?.controller === controller) delete entry.inflight;
      }
    };
    const promise = run();
    const queued = promise.catch(() => undefined);
    nodeQueues.set(call.node, queued);
    void queued.then(() => {
      if (nodeQueues.get(call.node) === queued) nodeQueues.delete(call.node);
    });
    notify();
    return { controller, before, promise, waiters: 0 };
  };

  const join = async (
    key: string,
    entry: Kept,
    inflight: Inflight,
    signal?: AbortSignal,
  ): Promise<LookupEntry> => {
    if (signal?.aborted) throw aborted();
    inflight.waiters += 1;
    let left = false;
    const leave = (): void => {
      if (left) return;
      left = true;
      inflight.waiters -= 1;
      if (inflight.waiters === 0 && entry.inflight === inflight) {
        inflight.controller.abort();
        delete entry.inflight;
        if (inflight.before) {
          entry.state = inflight.before;
        } else if (kept.get(key) === entry) {
          kept.delete(key);
        }
        notify();
      }
    };
    try {
      if (!signal) return await inflight.promise;
      return await new Promise<LookupEntry>((resolve, reject) => {
        const onAbort = (): void => {
          leave();
          reject(aborted());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        inflight.promise
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", onAbort));
      });
    } finally {
      if (!left) {
        left = true;
        inflight.waiters -= 1;
      }
    }
  };

  /** Kept answers that match become old; a failure with no answer is dropped, so showing it asks again. */
  const makeOld = (
    matches: (key: readonly [string, ...unknown[]], entry: Kept) => boolean,
  ): void => {
    let changed = false;
    for (const [key, entry] of kept) {
      if (!matches(JSON.parse(key) as [string, ...unknown[]], entry)) continue;
      if (entry.answer) {
        entry.old = true;
        changed = true;
      } else if (!entry.inflight) {
        kept.delete(key);
        changed = true;
      }
    }
    if (changed) notify();
  };

  const request = (
    call: LookupCall,
    options: LookupRequestOptions = {},
  ): Promise<LookupEntry> => {
    const key = keyOf(call);
    let entry = kept.get(key);
    // A failed or paused answer stays until a trigger: Try again, other
    // arguments, or an invalidation. Showing it never asks again by itself.
    if (entry && !entry.inflight && !entry.old && !options.refresh)
      return Promise.resolve(entry.state);
    if (!entry) {
      entry = { state: { state: "loading" }, old: false };
      kept.set(key, entry);
    }
    if (!entry.inflight)
      entry.inflight = start(
        entry,
        call,
        options.askedBy ?? "edit",
        options.accept,
      );
    return join(key, entry, entry.inflight, options.signal);
  };

  const snapshotEntries = (): ReadonlyMap<string, LookupEntry> =>
    new Map([...kept].map(([key, entry]) => [key, entry.state]));

  return {
    request,
    async resolve(call, use, options) {
      const current = kept.get(keyOf(call));
      const fresh =
        current !== undefined &&
        !current.old &&
        (current.inflight !== undefined || current.state.state === "ready");
      const entry = await request(call, {
        signal: options.signal,
        askedBy: "press",
        refresh: !fresh,
      });
      if (entry.state === "paused") return { state: "paused" };
      if (entry.state === "ready") {
        if (use === "options" && !isLookupOptions(entry.answer))
          return { state: "failed", reason: "wrong-shape" };
        if (use === "options") return { state: "ready", value: entry.answer };
        const cached = kept.get(keyOf(call));
        if (cached?.state !== entry || cached.answer?.typed === undefined)
          return { state: "failed", reason: "wrong-shape" };
        return { state: "ready", value: cached.answer.typed };
      }
      return {
        state: "failed",
        reason: entry.state === "loading" ? "failed" : entry.reason,
      };
    },
    entry(call) {
      return kept.get(keyOf(call))?.state;
    },
    snapshot() {
      const states = snapshotEntries();
      return (call) => states.get(keyOf(call));
    },
    snapshotEntries,
    isOld(call) {
      return kept.get(keyOf(call))?.old ?? false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invalidate(functions) {
      const names = functions ? new Set(functions) : undefined;
      makeOld(([name]) => names === undefined || names.has(name));
    },
    filesChanged() {
      makeOld(
        (_key, entry) =>
          "reason" in entry.state && entry.state.reason === "file-unchecked",
      );
    },
    answerRecorded(call, value) {
      const entry = kept.get(keyOf(call));
      if (
        entry?.answer === undefined ||
        entry.old ||
        lookupArgsJson(entry.answer.value) === lookupArgsJson(value)
      )
        return;
      entry.old = true;
      notify();
    },
    setPartition(next) {
      if (
        next.backend === partition.backend &&
        next.epoch === partition.epoch &&
        next.principal === partition.principal
      ) {
        return;
      }
      partition = next;
      const dropped = kept;
      kept = new Map();
      for (const entry of dropped.values()) entry.inflight?.controller.abort();
      notify();
    },
    dispose() {
      for (const entry of kept.values()) entry.inflight?.controller.abort();
      kept = new Map();
      listeners.clear();
    },
  };
}
