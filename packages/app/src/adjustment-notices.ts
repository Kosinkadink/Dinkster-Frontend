import { adjustmentKeys, adjustmentUndoReplay, adjustmentWiresSurvive, holdsRecorded, pathsOverlap } from "./adjustment-replay.js"
import { asNodeId, createSignal, elaborateInterface, elabInputsOf, buildGraphConnectivity, type HistorySnapshotRecord, type PatchOp, replayHistoryOps, jsonSameValue, invertOps, type SessionOp, t, type StoredNumberFix, type StoredProblemFix, type WorkflowDocument } from "@dinkster/core"
import { firstOccurrencePaths, reconcileGraphNavigation, type Tab, type Adjustment, type AdjustmentNotice, type AdjustmentNoticeState } from "./app-state-navigation.js"
import type { AppState } from "./app-state.js"
import { AppStatePiece } from "./app-state-piece.js"

type AdjustmentNoticesHost = Pick<
  AppState,
  | "tabs"
  | "registryForTab"
  | "resolverWithVirtualNodes"
  | "keptNumberFixes"
>;

/**
 * The notice of the changes the editor made by itself in a tab, such as a
 * number moved inside its limits or a removed choice replaced: what it
 * lists, its Undo and Redo of exactly those changes, and whether it is
 * dismissed. Notices live for the session and are never stored in documents.
 */
export class AdjustmentNotices extends AppStatePiece<AdjustmentNoticesHost> {
  /** Session-only reports of the editor's own changes, per tab; never stored in documents. */
  readonly adjustmentNotices = createSignal<
    ReadonlyMap<string, AdjustmentNotice>
  >(new Map());

  reportNumberAdjustments(
    tab: Tab,
    fixes: readonly StoredProblemFix[],
    record: HistorySnapshotRecord,
    document: WorkflowDocument,
    leadingEdit: boolean,
  ): void {
    const byOwner = new Map<string, StoredNumberFix[]>();
    for (const fix of fixes) {
      if (fix.kind !== "number") continue;
      const key = JSON.stringify([
        fix.owner.graphId,
        fix.owner.nodeId,
        fix.owner.valueKey,
      ]);
      byOwner.set(key, [...(byOwner.get(key) ?? []), fix]);
    }
    // Notice Undo takes back corrections, not the user's leading edit.
    if (leadingEdit) {
      const forward: PatchOp[] = [...byOwner.values()].map(([fix]) => ({
        op: "replace",
        path: [
          "graphs",
          fix!.owner.graphId,
          "nodes",
          fix!.owner.nodeId,
          "values",
          fix!.owner.valueKey,
        ],
        oldValue: fix!.before,
        value:
          document.graphs[fix!.owner.graphId]!.nodes[fix!.owner.nodeId]!.values[
            fix!.owner.valueKey
          ]!,
      }));
      record = { forward, inverse: invertOps(forward) };
    }
    const paths = firstOccurrencePaths(document);
    this.reportAdjustments(
      tab,
      record,
      [...byOwner.values()].map((causes): Adjustment => {
        const fix = causes[0]!;
        const node = document.graphs[fix.part.graphId]!.nodes[fix.part.nodeId]!;
        const instancePath = fix.part.instancePath?.length
          ? fix.part.instancePath.map(asNodeId)
          : (paths.get(fix.part.graphId) ?? []);
        return {
          kind: "numberOutsideLimits",
          graphId: fix.part.graphId,
          nodeId: fix.part.nodeId,
          rowValueKey: fix.valueKey,
          numberCauses: causes.map(({ before, stamp, owner }) => ({
            before,
            stamp,
            owner,
          })),
          node:
            node.title ??
            this.app.registryForTab(tab)?.resolve(node.type)?.displayName ??
            node.type,
          details: [
            t("fixesNotice.change.numberOutsideLimits", {
              row: fix.label,
              before: String(fix.before),
              after: String(fix.after),
            }),
          ],
          count: 1,
          anchor: {
            occurrence: { instancePath, node: asNodeId(fix.part.nodeId) },
          },
        };
      }),
      document,
    );
  }

  reportSharedNumberCorrections(tab: Tab, op: SessionOp): void {
    const forward: PatchOp[] = [];
    const adjustments: Adjustment[] = [];
    for (const correction of op.numericCorrections ?? []) {
      const cause = correction.causes[0]!;
      const { graphId, nodeId, valueKey } = correction.owner;
      const graph = tab.store.doc.graphs[cause.graphId];
      const node = graph?.nodes[cause.nodeId];
      if (node === undefined) continue;
      const schema = this.app.registryForTab(tab)?.resolve(node.type);
      const row =
        schema === undefined
          ? undefined
          : elabInputsOf(
              elaborateInterface(
                schema,
                node,
                buildGraphConnectivity(graph!)(node.id),
              ),
            ).find((row) => row.address.port === cause.valueKey);
      forward.push({
        op: "replace",
        path: ["graphs", graphId, "nodes", nodeId, "values", valueKey],
        oldValue: correction.before,
        value: correction.after,
      });
      adjustments.push({
        kind: "numberOutsideLimits",
        graphId: cause.graphId,
        nodeId: cause.nodeId,
        rowValueKey: cause.valueKey,
        numberCauses: correction.causes.map(({ stamp }) => ({
          before: correction.before,
          stamp,
          owner: correction.owner,
        })),
        node: node.title ?? schema?.displayName ?? node.type,
        details: [
          t("fixesNotice.change.numberOutsideLimits", {
            row: row?.spec.displayName ?? cause.valueKey,
            before: String(correction.before),
            after: String(correction.after),
          }),
        ],
        count: 1,
        anchor: {
          occurrence: {
            instancePath: cause.instancePath.map(asNodeId),
            node: asNodeId(cause.nodeId),
          },
        },
      });
    }
    this.reportAdjustments(
      tab,
      { forward, inverse: invertOps(forward) },
      adjustments,
    );
  }

  /**
   * Adds the changes the editor made by itself in one stored batch to the
   * tab's notice; an open Review keeps its place and selection. `record` is
   * the batch's own patches, which the notice's Undo and Redo replay.
   */
  reportAdjustments(
    tab: Tab,
    record: HistorySnapshotRecord,
    adjustments: readonly Adjustment[],
    document = tab.store.doc,
  ): void {
    if (adjustments.length === 0 || !this.app.tabs.get().includes(tab)) return;
    const before = replayHistoryOps(document, record.inverse).doc;
    this.adjustmentNotices.update((current) => {
      const previous = current.get(tab.id);
      const notice = previous?.undone === undefined ? previous : undefined;
      return new Map(current).set(tab.id, {
        owner: tab.id,
        adjustments: [...(notice?.adjustments ?? []), ...adjustments],
        records: [...(notice?.records ?? []), { ...record, before }],
        recordKinds: [...(notice?.recordKinds ?? []), adjustments[0]!.kind],
        dismissed: notice?.dismissed ?? false,
      });
    });
  }

  removeEditedNumberAdjustments(
    tabId: string,
    paths: readonly (readonly (string | number)[])[],
  ): void {
    const notice = this.adjustmentNotices.get().get(tabId);
    if (notice === undefined) return;
    const document = this.app.tabs.get().find((tab) => tab.id === tabId)?.store.doc;
    const affected = notice.adjustments.filter((adjustment) =>
      adjustment.numberCauses?.some(({ owner }) => {
        if (
          !paths.some((path) =>
            pathsOverlap(path, [
              "graphs",
              owner.graphId,
              "nodes",
              owner.nodeId,
              "values",
              owner.valueKey,
            ]),
          )
        )
          return false;
        const key = `${owner.graphId}/${owner.nodeId}#values.${owner.valueKey}`;
        const recorded = notice.records
          .flatMap((record) => record.forward)
          .filter((patch) =>
            adjustmentKeys(patch, "numberOutsideLimits").includes(key),
          )
          .at(-1);
        // A shared acknowledgement confirms the optimistic correction, not a later edit.
        return (
          notice.undone !== undefined ||
          recorded === undefined ||
          recorded.op === "remove" ||
          !jsonSameValue(
            document?.graphs[owner.graphId]?.nodes[owner.nodeId]?.values[
              owner.valueKey
            ],
            recorded.value,
          )
        );
      }),
    );
    if (affected.length === 0) return;
    // The runner publishes its automatic batch's record after the operation.
    // Wait for it so a successive correction is not mistaken for a personal edit.
    queueMicrotask(() =>
      this.adjustmentNotices.update((current) => {
        const latest = current.get(tabId);
        if (latest === undefined) return current;
        const removed = affected.filter(
          (adjustment) =>
            latest.adjustments.includes(adjustment) &&
            !adjustment.numberCauses!.some(({ owner }) => {
              const key = `${owner.graphId}/${owner.nodeId}#values.${owner.valueKey}`;
              const previous = notice.records
                .flatMap((record) => record.forward)
                .filter((patch) =>
                  adjustmentKeys(patch, "numberOutsideLimits").includes(key),
                )
                .at(-1);
              return (
                previous !== undefined &&
                previous.op !== "remove" &&
                latest.records.some(
                  (record, index) =>
                    index >= notice.records.length &&
                    latest.recordKinds[index] === "numberOutsideLimits" &&
                    record.forward.some(
                      (patch) =>
                        patch.op !== "add" &&
                        adjustmentKeys(patch, "numberOutsideLimits").includes(
                          key,
                        ) &&
                        jsonSameValue(patch.oldValue, previous.value),
                    ),
                )
              );
            }),
        );
        if (removed.length === 0) return current;
        const keys = new Set(
          removed.flatMap((adjustment) =>
            adjustment.numberCauses!.map(
              ({ owner }) =>
                `${owner.graphId}/${owner.nodeId}#values.${owner.valueKey}`,
            ),
          ),
        );
        const keep = (patch: PatchOp): boolean =>
          !adjustmentKeys(patch, "numberOutsideLimits").some((key) =>
            keys.has(key),
          );
        const adjustments = latest.adjustments.filter(
          (adjustment) => !removed.includes(adjustment),
        );
        const next = new Map(current);
        if (adjustments.length === 0) next.delete(tabId);
        else
          next.set(tabId, {
            ...latest,
            adjustments,
            records: latest.records.map((record, index) =>
              index < notice.records.length &&
              latest.recordKinds[index] === "numberOutsideLimits"
                ? {
                    ...record,
                    forward: record.forward.filter(keep),
                    inverse: record.inverse.filter(keep),
                  }
                : record,
            ),
            ...(latest.undone === undefined
              ? {}
              : {
                  undone: {
                    ...latest.undone,
                    redo: latest.undone.redo.filter(keep),
                  },
                }),
          });
        return next;
      }),
    );
  }

  /** Whether the document still holds the notice's changes, holds what they replaced, or neither. */
  adjustmentNoticeState(tabId: string): AdjustmentNoticeState | undefined {
    const notice = this.adjustmentNotices.get().get(tabId);
    const tab = this.app.tabs.get().find((candidate) => candidate.id === tabId);
    if (notice === undefined || tab === undefined) return undefined;
    if (notice.refusedAt === tab.store.revision) return "refused";
    if (holdsRecorded(tab.store.doc, this.adjustmentRedoOps(notice)))
      return "undone";
    return this.adjustmentUndoPlan(tab, notice) === undefined
      ? "refused"
      : "ready";
  }

  private adjustmentRedoOps(notice: AdjustmentNotice): readonly PatchOp[] {
    return (
      notice.undone?.redo ?? notice.records.flatMap((record) => record.forward)
    );
  }

  /**
   * What the notice's Undo puts back. An adjustment the user changed since,
   * in an edit still on their undo history, is left as it is and counted as
   * kept: a replaced node with its values and wires, or one removed choice.
   * Any other changed value, such as one another person changed in a shared
   * session, refuses the whole Undo (undefined).
   */
  private adjustmentUndoPlan(
    tab: Tab,
    notice: AdjustmentNotice,
  ): { readonly ops: readonly PatchOp[]; readonly kept: number } | undefined {
    const replay = adjustmentUndoReplay(
      tab.store.doc,
      tab.store.historySnapshot(),
      notice,
    );
    const registry = this.app.registryForTab(tab);
    try {
      return replay !== undefined &&
        adjustmentWiresSurvive(
          tab.store.doc,
          notice,
          replay.restored,
          this.app.resolverWithVirtualNodes(registry?.resolve ?? (() => undefined)),
          registry !== undefined,
        )
        ? replay
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Takes back every change the notice lists in one undo step, leaving every
   * other edit alone, and the adjustments the user changed since.
   */
  undoAdjustments(tabId: string): boolean {
    const notice = this.adjustmentNotices.get().get(tabId);
    const tab = this.app.tabs.get().find((candidate) => candidate.id === tabId);
    if (
      notice === undefined ||
      tab === undefined ||
      this.adjustmentNoticeState(tabId) !== "ready"
    )
      return false;
    const plan = this.adjustmentUndoPlan(tab, notice)!;
    // When the user changed every adjustment since, nothing is put back and all are reported kept.
    if (plan.ops.length > 0 && !this.replayAdjustments(tab, notice, plan.ops))
      return false;
    const keptNumbers = this.app.keptNumberFixes.get(tab.store) ?? new Map();
    for (const cause of notice.adjustments.flatMap(
      (adjustment) => adjustment.numberCauses ?? [],
    )) {
      const { graphId, nodeId, valueKey } = cause.owner;
      const key = JSON.stringify([graphId, nodeId, valueKey, cause.stamp]);
      if (
        tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[valueKey] ===
        cause.before
      )
        keptNumbers.set(key, cause);
    }
    this.app.keptNumberFixes.set(tab.store, keptNumbers);
    const undone = { redo: invertOps(plan.ops), kept: plan.kept };
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tabId, { ...notice, undone }),
    );
    return true;
  }

  /** Puts back what the notice's Undo took back, in one undo step. */
  redoAdjustments(tabId: string): boolean {
    const notice = this.adjustmentNotices.get().get(tabId);
    const tab = this.app.tabs.get().find((candidate) => candidate.id === tabId);
    if (
      notice === undefined ||
      tab === undefined ||
      this.adjustmentNoticeState(tabId) !== "undone"
    )
      return false;
    const redo = this.adjustmentRedoOps(notice);
    if (redo.length > 0 && !this.replayAdjustments(tab, notice, redo))
      return false;
    const { undone: _, ...rest } = notice;
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tabId, rest),
    );
    return true;
  }

  private replayAdjustments(
    tab: Tab,
    notice: AdjustmentNotice,
    ops: readonly PatchOp[],
  ): boolean {
    if (tab.store.replayRecorded(ops)) {
      reconcileGraphNavigation(tab);
      return true;
    }
    const refusedAt = tab.store.revision;
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tab.id, { ...notice, refusedAt }),
    );
    return false;
  }

  /** The cross: the notice leaves the canvas and its count stays in the status bar. */
  dismissAdjustmentNotice(tabId: string): void {
    // Once everything was taken back nothing stays adjusted, so no count remains.
    if (this.adjustmentNoticeState(tabId) === "undone")
      this.clearAdjustmentNotice(tabId);
    else this.setAdjustmentNoticeDismissed(tabId, true);
  }

  /** The status bar count brings the notice back. */
  reopenAdjustmentNotice(tabId: string): void {
    this.setAdjustmentNoticeDismissed(tabId, false);
  }

  private setAdjustmentNoticeDismissed(
    tabId: string,
    dismissed: boolean,
  ): void {
    const notice = this.adjustmentNotices.get().get(tabId);
    if (notice === undefined || notice.dismissed === dismissed) return;
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tabId, {
        ...notice,
        dismissed,
        reopened: !dismissed,
      }),
    );
  }

  /** Saving, closing or replacing the tab clears its notice and count; the changed values stay. */
  clearAdjustmentNotice(tabId: string): void {
    if (!this.adjustmentNotices.get().has(tabId)) return;
    this.adjustmentNotices.update((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
  }
}
