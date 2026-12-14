import type { NodeSchema, WorkflowDocument } from "@dinkster/core";
import { checkBuildAsset404 } from "./shell-route.js";
import { WorkflowWorkerSender } from "./workflow-worker-snapshot.js";

interface ViewInput {
  readonly document: WorkflowDocument | undefined;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly catalogPending?: boolean;
}
interface Request<Input> {
  readonly input: Input;
  readonly signature: string;
  readonly read: ((query: ViewRead) => unknown) | undefined;
}
export interface ViewRead {
  readonly key: string;
  readonly method: string;
  readonly args: readonly unknown[];
}
interface Slot<Input, Result> {
  desired: Request<Input>;
  running: Request<Input> | undefined;
  completed: Request<Input> | undefined;
  /** The worker evaluation that produced `result`, which follow-up questions name. */
  completedId?: number;
  failed?: Request<Input>;
  retried?: boolean;
  result: Result | undefined;
  completion: Promise<void>;
  settle: (() => void) | undefined;
  reads: readonly ViewRead[] | undefined;
}
export function sameExecutionDocument(
  left: WorkflowDocument,
  right: WorkflowDocument,
): boolean {
  return (
    left === right ||
    (Object.keys(left).length === Object.keys(right).length &&
      Object.entries(right).every(
        ([key, value]) =>
          key === "view" || value === left[key as keyof WorkflowDocument],
      ))
  );
}

const same = <Input extends ViewInput>(
  a: Request<Input> | undefined,
  b: Request<Input>,
  executionOnly: boolean,
): boolean =>
  a !== undefined &&
  (a.input.document === b.input.document ||
    (executionOnly &&
      a.input.document !== undefined &&
      b.input.document !== undefined &&
      sameExecutionDocument(a.input.document, b.input.document))) &&
  a.input.schemas === b.input.schemas &&
  a.signature === b.signature;

/** One running evaluation per view; obsolete evaluations are interrupted. */
export class WorkflowViewWorker<Input extends ViewInput, Result> {
  private worker: Worker | undefined;
  private workerReady = false;
  private sender = new WorkflowWorkerSender();
  private nextId = 0;
  private readonly slots = new Map<string, Slot<Input, Result>>();
  private readonly pending = new Map<number, Slot<Input, Result>>();
  private readonly frames = new Map<number, number>();
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly executionOnly: boolean;
  private readonly immediate: boolean;
  private received: Result | undefined;
  private nextAsk = 0;
  private readonly asks = new Map<number, (answer: unknown) => void>();

  constructor(
    private readonly spawn: () => Worker,
    private readonly evaluate: (
      input: Input,
      read?: (query: ViewRead) => unknown,
    ) => Result,
    private readonly changed: () => void,
    private readonly options?: {
      readonly executionOnly?: boolean;
      readonly immediate?: boolean;
      readonly receiveResult?: (
        previous: Result | undefined,
        value: unknown,
      ) => Result;
    },
  ) {
    this.executionOnly = options?.executionOnly === true;
    this.immediate = options?.immediate === true;
  }

  snapshot(
    key: string,
    input: Input,
    signature: string,
    read?: (query: ViewRead) => unknown,
  ): {
    readonly result: Result | undefined;
    readonly resultInput?: Input;
    readonly pending: boolean;
    readonly completion: Promise<void>;
  } {
    if (input.catalogPending) {
      this.release(key);
      return {
        result: undefined,
        pending: true,
        completion: Promise.resolve(),
      };
    }
    if (typeof Worker === "undefined")
      return {
        result: this.evaluate(input, read),
        resultInput: input,
        pending: false,
        completion: Promise.resolve(),
      };
    const desired = { input, signature, read };
    let slot = this.slots.get(key);
    if (slot === undefined) {
      slot = {
        desired,
        running: undefined,
        completed: undefined,
        result: undefined,
        completion: Promise.resolve(),
        settle: undefined,
        reads: undefined,
      };
      this.slots.set(key, slot);
    }
    const previousLineage = slot.desired.input.document?.lineage;
    if (previousLineage !== input.document?.lineage) slot.reads = undefined;
    if (!same(slot.desired, desired, this.executionOnly)) {
      delete slot.failed;
      slot.retried = false;
    }
    slot.desired = desired;
    if (
      this.workerReady &&
      slot.running !== undefined &&
      !same(slot.running, desired, this.executionOnly)
    )
      this.stopWorker();
    if (
      previousLineage !== undefined &&
      previousLineage !== input.document?.lineage
    )
      this.releaseUnusedLineage(previousLineage);
    const pending =
      !same(slot.completed, desired, this.executionOnly) &&
      !same(slot.failed, desired, this.executionOnly);
    if (pending && slot.settle === undefined) {
      slot.completion = new Promise((resolve) => {
        slot!.settle = resolve;
      });
    }
    this.startPending();
    return {
      result: slot.result,
      ...(slot.completed === undefined
        ? {}
        : { resultInput: slot.completed.input }),
      pending,
      completion: slot.completion,
    };
  }

  private startPending(): void {
    for (const slot of this.slots.values()) {
      if (
        same(slot.completed, slot.desired, this.executionOnly) ||
        same(slot.failed, slot.desired, this.executionOnly)
      ) {
        slot.settle?.();
        slot.settle = undefined;
      } else if (slot.running === undefined) this.start(slot);
    }
  }

  private start(slot: Slot<Input, Result>): void {
    const id = ++this.nextId;
    slot.running = slot.desired;
    this.pending.set(id, slot);
    const send = (): void => {
      this.timers.delete(id);
      if (!this.pending.has(id)) return;
      if (this.worker === undefined) {
        const worker = this.spawn();
        this.worker = worker;
        worker.onmessage = ({
          data,
        }: MessageEvent<{
          id: number;
          result?: Result;
          error?: string;
          reads?: readonly ViewRead[];
          dependencies?: readonly ViewRead[];
          reset?: boolean;
          ready?: boolean;
          ask?: number;
          answer?: unknown;
        }>) => {
          if (this.worker !== worker) return;
          if (data.ask !== undefined) {
            this.asks.get(data.ask)?.(data.answer);
            this.asks.delete(data.ask);
            return;
          }
          if (data.ready) {
            this.workerReady = true;
            for (const [id, slot] of this.pending) {
              if (!this.frames.has(id) && !this.timers.has(id))
                this.sendInput(id, slot);
            }
            return;
          }
          if (data.reset) this.received = undefined;
          const result =
            data.result === undefined
              ? undefined
              : this.options?.receiveResult === undefined
                ? data.result
                : (this.received = this.options.receiveResult(
                    this.received,
                    data.result,
                  ));
          const slot = this.pending.get(data.id);
          if (slot === undefined) return;
          if (data.reads !== undefined) {
            worker.postMessage({
              id: data.id,
              answers: new Map(
                data.reads.map((query) => [
                  query.key,
                  slot.running!.read?.(query),
                ]),
              ),
            });
            return;
          }
          this.pending.delete(data.id);
          const finished = slot.running!;
          slot.running = undefined;
          if (!same(finished, slot.desired, this.executionOnly)) {
            this.start(slot);
            return;
          }
          const settle = slot.settle;
          slot.settle = undefined;
          if (result !== undefined) {
            slot.result = result;
            slot.completed = finished;
            slot.completedId = data.id;
            slot.reads = data.dependencies;
            this.changed();
          } else console.error("Workflow view evaluation failed", data.error);
          settle?.();
        };
        worker.onerror = () => {
          if (this.worker !== worker) return;
          if (!this.workerReady) checkBuildAsset404();
          worker.onmessage = null;
          worker.onerror = null;
          worker.terminate();
          this.worker = undefined;
          this.workerReady = false;
          this.received = undefined;
          this.dropAsks();
          this.sender = new WorkflowWorkerSender();
          for (const frame of this.frames.values()) cancelAnimationFrame(frame);
          for (const timer of this.timers.values()) clearTimeout(timer);
          this.frames.clear();
          this.timers.clear();
          const interrupted = [...new Set(this.pending.values())];
          this.pending.clear();
          for (const slot of interrupted) {
            slot.running = undefined;
            if (!slot.retried) {
              slot.retried = true;
              this.start(slot);
            } else {
              // Another input or the reconnect's new schemas permits another attempt.
              slot.failed = slot.desired;
              slot.settle?.();
              slot.settle = undefined;
            }
          }
          this.changed();
        };
      }
      this.sendInput(id, slot);
    };
    if (this.immediate || typeof requestAnimationFrame === "undefined") send();
    else
      this.frames.set(
        id,
        requestAnimationFrame(() => {
          this.frames.delete(id);
          this.timers.set(id, setTimeout(send, 0));
        }),
      );
  }

  private sendInput(id: number, slot: Slot<Input, Result>): void {
    // Input changes during script loading replace the queued input, not the worker.
    if (!this.workerReady) return;
    slot.running = slot.desired;
    const answers =
      slot.reads === undefined
        ? undefined
        : new Map(
            slot.reads.map((query) => [query.key, slot.running!.read?.(query)]),
          );
    this.sender.send(this.worker!, id, slot.running.input, answers);
  }

  /**
   * Ask the worker about the result this view currently holds. The worker kept what it
   * built, so the question costs no rebuild. No answer when the view is out of date.
   */
  ask(key: string, question: unknown): Promise<unknown> {
    const slot = this.slots.get(key);
    if (
      this.worker === undefined ||
      slot?.completedId === undefined ||
      slot.running !== undefined ||
      !same(slot.completed, slot.desired, this.executionOnly)
    )
      return Promise.resolve(undefined);
    const ask = ++this.nextAsk;
    this.worker.postMessage({ id: slot.completedId, ask, question });
    return new Promise((resolve) => {
      this.asks.set(ask, resolve);
    });
  }

  private dropAsks(): void {
    for (const resolve of this.asks.values()) resolve(undefined);
    this.asks.clear();
  }

  release(key: string): void {
    const slot = this.slots.get(key);
    if (slot === undefined) return;
    if (slot.running !== undefined) this.stopWorker();
    slot.settle?.();
    this.slots.delete(key);
    if (this.slots.size === 0) this.dispose();
    else {
      if (slot.desired.input.document !== undefined)
        this.releaseUnusedLineage(slot.desired.input.document.lineage);
      this.startPending();
    }
  }

  private releaseUnusedLineage(lineage: string): void {
    if (
      this.workerReady &&
      this.worker !== undefined &&
      ![...this.slots.values()].some(
        (slot) => slot.desired.input.document?.lineage === lineage,
      )
    ) {
      this.sender.release(this.worker, lineage);
    }
  }

  private stopWorker(): void {
    // A cancel message cannot interrupt synchronous work inside the worker.
    if (this.worker !== undefined) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = undefined;
    this.workerReady = false;
    this.received = undefined;
    this.dropAsks();
    for (const slot of this.slots.values()) delete slot.completedId;
    this.sender = new WorkflowWorkerSender();
    for (const frame of this.frames.values()) cancelAnimationFrame(frame);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.frames.clear();
    this.timers.clear();
    for (const slot of this.slots.values()) slot.running = undefined;
    this.pending.clear();
  }

  dispose(): void {
    this.stopWorker();
    for (const slot of this.slots.values()) slot.settle?.();
    this.slots.clear();
  }
}
