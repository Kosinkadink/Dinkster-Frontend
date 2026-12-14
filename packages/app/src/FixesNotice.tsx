import { Show, createMemo, createSignal, onCleanup } from "solid-js";
import { schemaForEditorRole, type NodeSchema } from "@dinkster/core";
import {
  ProductFixesNotice,
  type FixesNoticeChange,
  type FixesNoticeStrings,
} from "@dinkster/ui";
import type {
  Adjustment,
  AdjustmentNotice,
  AppState,
  Tab,
} from "./app-state.js";
import { adjustmentNoticeStatus } from "./adjustment-replay.js";
import { WORKFLOW_PRIORITY_READERS } from "./workflow-thread.js";
import { WorkflowViewWorker } from "./workflow-view-worker.js";
import { usedSchemasForDocument } from "./workflow-worker-snapshot.js";
import { useAppMessage } from "./locale.js";
import { useSignal } from "./solid-adapter.js";

const targetOf = (adjustment: Adjustment) =>
  JSON.stringify([
    adjustment.graphId,
    adjustment.anchor?.occurrence?.instancePath ?? null,
    adjustment.nodeId,
  ]);

/** The notice's words in the app's language. */
export function useFixesNoticeStrings(): () => FixesNoticeStrings {
  const message = useAppMessage();
  return () => ({
    adjusted: (count) => message("fixesNotice.adjusted", { count }),
    adjustedCompact: (count) => message("fixesNotice.count", { count }),
    undone: message("fixesNotice.undone"),
    review: message("fixesNotice.review"),
    undo: message("fixesNotice.undo"),
    redo: message("fixesNotice.redo"),
    dismiss: message("fixesNotice.dismiss"),
    refused: message("fixesNotice.refused"),
    heading: message("fixesNotice.heading"),
    summary: (changes, nodes) =>
      message("fixesNotice.summary", { changes, nodes }),
    group: (kind, count) =>
      message("fixesNotice.group", {
        kind: message(`fixesNotice.kind.${kind}`),
        count,
      }),
    settings: message("fixesNotice.settings"),
  });
}

/**
 * The active workflow tab's notice of the changes the editor made by itself,
 * in the shared toast stack until it is dismissed, saved or closed.
 */
export function FixesNotice(props: { app: AppState; tab: Tab }) {
  const message = useAppMessage();
  const strings = useFixesNoticeStrings();
  const notices = useSignal(props.app.adjustmentNotices);
  const notice = () => notices().get(props.tab.id);
  const shownNotice = createMemo(() => {
    const current = notice();
    return current === undefined || current.dismissed ? undefined : current;
  });
  const isShown = createMemo(() => shownNotice() !== undefined);
  const document = createMemo(() =>
    isShown() ? useSignal(props.tab.store.document) : undefined,
  );
  const registry = createMemo(() =>
    isShown()
      ? useSignal(props.app.backendForTab(props.tab).registry)
      : undefined,
  );
  const extensionRevision = useSignal(props.app.extensionRevision);
  const emptySchemaState = {
    schemas: new Map<string, NodeSchema>(),
    editorRoles: new Map<string, NodeSchema>(),
    schemasAvailable: false,
    typeAcceptance: undefined as ReturnType<
      NonNullable<import("@dinkster/core").SchemaResolver["typeAcceptance"]>
    >,
  };
  const collectRecordTypes = (
    current: AdjustmentNotice,
  ): ReadonlySet<string> => {
    const found = new Set<string>();
    const visit = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      const record = value as Record<string, unknown>;
      if (typeof record["type"] === "string" && !record["type"].startsWith("#"))
        found.add(record["type"]);
      for (const child of Object.values(record)) visit(child);
    };
    for (const entry of current.records) {
      visit(entry.forward);
      visit(entry.inverse);
    }
    if (current.undone !== undefined) visit(current.undone.redo);
    return found;
  };
  const schemas = createMemo(() => {
    const current = shownNotice();
    if (current === undefined) return emptySchemaState;
    extensionRevision();
    const doc = document()?.() ?? props.tab.store.doc;
    const backend = registry()?.();
    const virtual = [...props.app.virtualNodeKinds.values()].map(
      (kind) => kind.schema,
    );
    const editorRoles = new Map<string, NodeSchema>();
    for (const schema of virtual) {
      if (schema.editorRole === undefined || editorRoles.has(schema.editorRole))
        continue;
      const resolved =
        schemaForEditorRole(virtual, schema.editorRole) ??
        backend?.resolve.forEditorRole?.(schema.editorRole);
      if (resolved !== undefined) editorRoles.set(schema.editorRole, resolved);
    }
    const used = usedSchemasForDocument(
      doc,
      (type) => props.app.virtualNodeSchema(type) ?? backend?.schemas.get(type),
      collectRecordTypes(current),
      editorRoles.values(),
    );
    return {
      schemas: used,
      authoritativeSchemas: backend !== undefined,
      editorRoles,
      schemasAvailable: backend !== undefined,
      typeAcceptance: backend?.resolve.typeAcceptance?.(),
    };
  });
  const [tick, setTick] = createSignal(0);
  const worker = new WorkflowViewWorker(
    undefined,
    adjustmentNoticeStatus,
    () => setTick((tick) => tick + 1),
    {
      ...(props.app.workflowThreads === undefined
        ? {}
        : {
            thread: {
              pool: props.app.workflowThreads,
              kind: "adjustmentNotice",
              priority: WORKFLOW_PRIORITY_READERS,
              keepAllProvidedSchemas: true,
            },
          }),
    },
  );
  onCleanup(() => worker.dispose());
  let previousNotice: AdjustmentNotice | undefined;
  let noticeGeneration = 0;
  const state = createMemo(() => {
    const current = shownNotice();
    if (current === undefined) {
      worker.dispose();
      return undefined;
    }
    tick();
    const doc = document()?.() ?? props.tab.store.doc;
    if (previousNotice !== current) {
      previousNotice = current;
      noticeGeneration++;
    }
    const result = worker.snapshot(
      "notice",
      {
        document: doc,
        history: props.tab.store.historySnapshot(),
        notice: current,
        revision: props.tab.store.revision,
        ...schemas(),
      },
      `${props.tab.id}:${noticeGeneration}:${props.tab.store.revision}`,
    );
    return {
      state: result.result ?? "ready",
      pending: result.pending || result.result === undefined,
    };
  });
  const changes = createMemo((): readonly FixesNoticeChange[] =>
    (notice()?.adjustments ?? []).map((adjustment, index) => ({
      id: String(index),
      kind: adjustment.kind,
      target: targetOf(adjustment),
      node: adjustment.node,
      text: [
        ...(adjustment.kind === "replaced"
          ? [message("fixesNotice.change.replaced")]
          : []),
        ...adjustment.details,
      ].join("\n"),
      count: adjustment.count,
    })),
  );
  const choose = (target: string) => {
    const adjustments =
      notice()?.adjustments.filter(
        (candidate) => targetOf(candidate) === target,
      ) ?? [];
    const adjustment = adjustments[0];
    if (adjustment?.anchor === undefined) return;
    const row = adjustments.every(
      (candidate) => candidate.rowValueKey === adjustment.rowValueKey,
    )
      ? adjustment.rowValueKey
      : undefined;
    props.app.activeTabId.set(props.tab.id);
    props.app.diagnosticFocus.set({
      tab: props.tab,
      anchor: adjustment.anchor,
      ...(row === undefined ? {} : { focusRow: row }),
    });
  };
  return (
    <Show when={notice() !== undefined && !notice()!.dismissed && state()}>
      {(current) => (
        <div class="dinkster-toast-row" data-testid="fixes-notice">
          <ProductFixesNotice
            presentation="toast"
            changes={changes()}
            state={current().state}
            pending={current().pending}
            strings={
              notice()!.undone?.kept
                ? {
                    ...strings(),
                    undone: message("fixesNotice.undoneKept", {
                      count: notice()!.undone!.kept,
                    }),
                  }
                : strings()
            }
            reviewOpen={notice()!.reopened === true}
            onChoose={choose}
            onUndo={() => props.app.undoAdjustments(props.tab.id)}
            onRedo={() => props.app.redoAdjustments(props.tab.id)}
            onDismiss={() => props.app.dismissAdjustmentNotice(props.tab.id)}
            onSettings={() =>
              props.app.openSettings({
                category: "automaticFixes",
                id: "execution.reviewUpgrades",
              })
            }
          />
        </div>
      )}
    </Show>
  );
}
