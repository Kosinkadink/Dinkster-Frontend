import type { NodeSchema, WorkflowDocument } from "@dinkster/core";
import { checkBuildAsset404 } from "./shell-route.js";
import {
  WORKFLOW_PRIORITY_DISPLAYED_SCENE,
  type WorkflowTaskKind,
  type WorkflowThread,
  type WorkflowThreadPool,
} from "./workflow-thread.js";
import { WorkflowWorkerSender } from "./workflow-worker-snapshot.js";

interface ViewInput {
  readonly document: WorkflowDocument | undefined;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly authoritativeSchemas?: boolean;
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
  readonly slotKey: string;
  readonly viewKey: string;
  readonly lineage: string | undefined;
  desired: Request<Input>;
  running: Request<Input> | undefined;
  runningId?: number;
  runningThread?: WorkflowThread;
  completed: Request<Input> | undefined;
  /** The worker evaluation that produced `result`, which follow-up questions name. */
  completedId?: number;
  failed?: Request<Input>;
  retried?: boolean;
  received?: Result;
  result: Result | undefined;
  completion: Promise<void>;
  settle: (() => void) | undefined;
  reads: readonly ViewRead[] | undefined;
}

export interface WorkflowViewThreadBinding {
  readonly pool: WorkflowThreadPool;
  readonly kind: WorkflowTaskKind;
  readonly priority: number;
  readonly keepAllProvidedSchemas?: boolean;
}

export function sameExcept(left: object, right: object, key: string): boolean {
  const before = Object.entries(left).filter(([name]) => name !== key);
  const after = Object.entries(right).filter(([name]) => name !== key);
  return (
    before.length === after.length &&
    after.every(
      ([name, value]) =>
        Object.hasOwn(left, name) &&
        value === (left as Record<string, unknown>)[name],
    )
  );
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

let nextViewWorkerId = 0;

/** One running evaluation per view; obsolete evaluations are interrupted. */
export class WorkflowViewWorker<Input extends ViewInput, Result> {
  private readonly viewWorkerId = ++nextViewWorkerId;
  private worker: Worker | undefined;
  private workerReady = false;
  private sender = new WorkflowWorkerSender();
  private nextId = 0;
  private readonly slots = new Map<string, Slot<Input, Result>>();
  private readonly activeLineageByViewKey = new Map<string, string>();
  private readonly pending = new Map<number, Slot<Input, Result>>();
  private readonly frames = new Map<number, number>();
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly executionOnly: boolean;
  private readonly immediate: boolean;
  private readonly threadBinding: WorkflowViewThreadBinding | undefined;
  private unsubscribePoolRelease: (() => void) | undefined;
  private readonly resetUnsubscribes = new Map<WorkflowThread, () => void>();
  private received: Result | undefined;
  private nextAsk = 0;
  private readonly asks = new Map<number, (answer: unknown) => void>();

  constructor(
    private readonly spawn: (() => Worker) | undefined,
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
      readonly thread?: WorkflowViewThreadBinding;
    },
  ) {
    this.executionOnly = options?.executionOnly === true;
    this.immediate = options?.immediate === true;
    this.threadBinding = options?.thread;
    if (this.threadBinding !== undefined) {
      this.unsubscribePoolRelease = this.threadBinding.pool.onReleaseLineage(
        (lineage) => {
          this.releaseLineageSlots(lineage);
        },
      );
    }
  }

  private internalKey(key: string, lineage: string | undefined): string {
    return this.threadBinding !== undefined && lineage !== undefined
      ? `${lineage}\u0000${key}`
      : key;
  }

  private threadSlotName(key: string): string {
    // Split panes can read the same lineage concurrently, with different snapshots.
    return `${this.threadBinding!.kind}:${this.viewWorkerId}:${key}`;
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
    if (
      typeof Worker === "undefined" ||
      (this.threadBinding === undefined && this.spawn === undefined) ||
      (this.threadBinding !== undefined && input.document === undefined)
    ) {
      return {
        result: this.evaluate(input, read),
        resultInput: input,
        pending: false,
        completion: Promise.resolve(),
      };
    }
    if (
      this.threadBinding !== undefined &&
      this.unsubscribePoolRelease === undefined
    ) {
      this.unsubscribePoolRelease = this.threadBinding.pool.onReleaseLineage(
        (released) => {
          this.releaseLineageSlots(released);
        },
      );
    }
    const lineage = input.document?.lineage;
    if (this.threadBinding !== undefined && lineage !== undefined) {
      this.activeLineageByViewKey.set(key, lineage);
    }
    const slotKey = this.internalKey(key, lineage);
    const desired = { input, signature, read };
    let slot = this.slots.get(slotKey);
    if (slot === undefined) {
      slot = {
        slotKey,
        viewKey: key,
        lineage,
        desired,
        running: undefined,
        completed: undefined,
        result: undefined,
        completion: Promise.resolve(),
        settle: undefined,
        reads: undefined,
      };
      this.slots.set(slotKey, slot);
    }
    const previousLineage = slot.desired.input.document?.lineage;
    if (previousLineage !== lineage) slot.reads = undefined;
    if (!same(slot.desired, desired, this.executionOnly)) {
      delete slot.failed;
      slot.retried = false;
    }
    slot.desired = desired;
    if (this.threadBinding !== undefined) {
      if (
        slot.running !== undefined &&
        !same(slot.running, desired, this.executionOnly)
      ) {
        this.cancelThreadSlot(slot);
      }
    } else {
      if (
        this.workerReady &&
        slot.running !== undefined &&
        !same(slot.running, desired, this.executionOnly)
      )
        this.stopWorker();
      if (previousLineage !== undefined && previousLineage !== lineage)
        this.releaseUnusedLineage(previousLineage);
    }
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

  private cancelScheduled(id: number): void {
    const frame = this.frames.get(id);
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
      this.frames.delete(id);
    }
    const timer = this.timers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
  }

  private cancelThreadSlot(slot: Slot<Input, Result>): void {
    if (slot.runningId !== undefined) {
      this.cancelScheduled(slot.runningId);
      this.pending.delete(slot.runningId);
      slot.runningThread?.cancel(slot.runningId);
      delete slot.runningId;
    }
    delete slot.runningThread;
    slot.running = undefined;
  }

  private releaseThreadSlot(slot: Slot<Input, Result>): void {
    this.cancelThreadSlot(slot);
    if (
      slot.lineage !== undefined &&
      this.threadBinding!.pool.hasThread(slot.lineage)
    ) {
      this.threadBinding!.pool
        .threadFor(slot.lineage)
        .releaseSlot(this.threadSlotName(slot.viewKey));
    }
  }

  private releaseLineageSlots(lineage: string): void {
    for (const [viewKey, active] of [...this.activeLineageByViewKey]) {
      if (active === lineage) this.activeLineageByViewKey.delete(viewKey);
    }
    for (const [slotKey, slot] of [...this.slots]) {
      if (slot.lineage !== lineage) continue;
      this.cancelThreadSlot(slot);
      slot.settle?.();
      slot.settle = undefined;
      this.slots.delete(slotKey);
    }
  }

  private startPending(): void {
    for (const slot of this.slots.values()) {
      if (
        same(slot.completed, slot.desired, this.executionOnly) ||
        same(slot.failed, slot.desired, this.executionOnly)
      ) {
        slot.settle?.();
        slot.settle = undefined;
      } else if (slot.running === undefined) {
        if (this.threadBinding !== undefined) this.startOnThread(slot);
        else this.start(slot);
      }
    }
  }

  private startOnThread(slot: Slot<Input, Result>): void {
    const lineage = slot.desired.input.document?.lineage;
    if (lineage === undefined || this.threadBinding === undefined) return;
    const scheduleId = ++this.nextId;
    slot.running = slot.desired;
    slot.runningId = scheduleId;
    this.pending.set(scheduleId, slot);
    const send = (): void => {
      this.timers.delete(scheduleId);
      if (
        this.pending.get(scheduleId) !== slot ||
        slot.runningId !== scheduleId
      )
        return;
      this.pending.delete(scheduleId);
      const thread = this.threadBinding!.pool.threadFor(lineage);
      if (!this.resetUnsubscribes.has(thread)) {
        this.resetUnsubscribes.set(
          thread,
          thread.onReset(() => {
            for (const candidate of this.slots.values()) {
              if (candidate.lineage === lineage) {
                delete candidate.received;
                delete candidate.completedId;
              }
            }
          }),
        );
      }
      slot.running = slot.desired;
      slot.runningThread = thread;
      const answers =
        slot.reads === undefined
          ? undefined
          : new Map(
              slot.reads.map((query) => [
                query.key,
                slot.running!.read?.(query),
              ]),
            );
      const threadId = thread.submit<Input, Result>(
        this.threadSlotName(slot.viewKey),
        this.threadBinding!.kind,
        this.threadBinding!.priority,
        slot.running.input,
        answers,
        {
          read: slot.running.read,
          ...(this.options?.receiveResult === undefined
            ? {}
            : { decodeResult: this.options.receiveResult }),
          ...(this.threadBinding!.keepAllProvidedSchemas === true
            ? { keepAllProvidedSchemas: true }
            : {}),
          onResult: (completedId, decoded, dependencies) => {
            if (slot.runningThread !== thread || slot.runningId !== threadId)
              return;
            const finished = slot.running!;
            slot.running = undefined;
            delete slot.runningId;
            delete slot.runningThread;
            if (!same(finished, slot.desired, this.executionOnly)) {
              this.startOnThread(slot);
              return;
            }
            const settle = slot.settle;
            slot.settle = undefined;
            if (decoded !== undefined) {
              // Keep a deleted node's hidden-row questions for one more picture.
              // Undo can then supply fresh validation without a second layout.
              const before = slot.completed?.input.document?.graphs;
              const after = finished.input.document?.graphs;
              if (
                this.threadBinding?.kind === "scenes" &&
                this.threadBinding.priority === WORKFLOW_PRIORITY_DISPLAYED_SCENE &&
                before && after && before !== after
              ) {
                const removed = slot.reads?.filter(({ method, args }) => {
                  if (method !== "problem") return false;
                  const [graph, , row] = args as readonly [string, unknown, { nodeId: string }];
                  return before[graph]?.nodes[row.nodeId] && !after[graph]?.nodes[row.nodeId];
                });
                if (removed?.length) dependencies = [...(dependencies ?? []), ...removed];
              }
              slot.result = decoded;
              slot.completed = finished;
              slot.completedId = completedId;
              slot.reads = dependencies;
              this.changed();
            } else {
              console.error("Workflow view evaluation failed");
            }
            settle?.();
          },
          onError: (_failedId, error) => {
            if (slot.runningThread !== thread || slot.runningId !== threadId)
              return;
            slot.running = undefined;
            delete slot.runningId;
            delete slot.runningThread;
            if (error !== "Workflow closed") {
              slot.failed = slot.desired;
              console.error("Workflow view evaluation failed", error);
              this.changed();
            }
            const settle = slot.settle;
            slot.settle = undefined;
            settle?.();
          },
        },
      );
      slot.runningId = threadId;
    };
    if (this.immediate || typeof requestAnimationFrame === "undefined") send();
    else
      this.frames.set(
        scheduleId,
        requestAnimationFrame(() => {
          this.frames.delete(scheduleId);
          this.timers.set(scheduleId, setTimeout(send, 0));
        }),
      );
  }

  private start(slot: Slot<Input, Result>): void {
    const id = ++this.nextId;
    slot.running = slot.desired;
    this.pending.set(id, slot);
    const send = (): void => {
      this.timers.delete(id);
      if (!this.pending.has(id)) return;
      if (this.worker === undefined) {
        const worker = this.spawn!();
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
  ask(key: string, question: unknown, lineage?: string): Promise<unknown> {
    if (this.threadBinding !== undefined) {
      const targetLineage = lineage ?? this.activeLineageByViewKey.get(key);
      if (
        targetLineage === undefined ||
        !this.threadBinding.pool.hasThread(targetLineage)
      ) {
        return Promise.resolve(undefined);
      }
      const slot = this.slots.get(this.internalKey(key, targetLineage));
      if (
        slot?.completedId === undefined ||
        slot.running !== undefined ||
        !same(slot.completed, slot.desired, this.executionOnly)
      ) {
        return Promise.resolve(undefined);
      }
      return this.threadBinding.pool
        .threadFor(targetLineage)
        .ask(slot.completedId, this.threadSlotName(key), question);
    }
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
    if (this.threadBinding !== undefined) {
      this.activeLineageByViewKey.delete(key);
      for (const [slotKey, slot] of [...this.slots]) {
        if (slot.viewKey !== key) continue;
        this.releaseThreadSlot(slot);
        slot.settle?.();
        slot.settle = undefined;
        this.slots.delete(slotKey);
      }
      return;
    }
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
    if (this.threadBinding !== undefined) {
      this.unsubscribePoolRelease?.();
      this.unsubscribePoolRelease = undefined;
      for (const unsubscribe of this.resetUnsubscribes.values()) unsubscribe();
      this.resetUnsubscribes.clear();
      for (const slot of this.slots.values()) {
        this.releaseThreadSlot(slot);
        slot.settle?.();
      }
      this.slots.clear();
      this.activeLineageByViewKey.clear();
      this.pending.clear();
      return;
    }
    this.stopWorker();
    for (const slot of this.slots.values()) slot.settle?.();
    this.slots.clear();
  }
}
