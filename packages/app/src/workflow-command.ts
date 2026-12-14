import {
  buildSceneKept,
  CanvasRenderer,
  defaultTokens,
  planNodeDrop,
  retainFrameSceneInput,
  type BuildSceneInput,
  type Scene,
  type SceneKeep,
  type WidgetMeasure,
} from "@dinkster/canvas";
import { lookupArgsJson } from "@dinkster/client";
import {
  applyStoredProblemFixes,
  asNodeId,
  coreCommandRegistry,
  createTransactionBuilder,
  diag,
  DocumentStore,
  documentNodeResolver,
  documentResolver,
  executeCommand,
  completeIncompleteImport,
  initializeBoundaryViews,
  jsonSameValue,
  occurrenceDynamicView,
  onEditParts,
  ownedDocument,
  runSteps,
  schemaForEditorRole,
  setLocale,
  t,
  uncounted,
  type ComfyTranslation,
  type ActionHost,
  type ActionSession,
  type CommandInvocation,
  type CommandOutcome,
  type Diagnostic,
  type DocumentCommandEvaluator,
  type Json,
  type JsonObject,
  type NodeSchema,
  type PressOutcome,
  type SchemaResolver,
  type StoredNumberFix,
  type StoredRuleFix,
  type WorkflowDocument,
} from "@dinkster/core";
import {
  frameEditGeometry,
  commandGeometry,
  importedHelperGeometry,
} from "./command-geometry.js";
import {
  scanWorkflowProblems,
  type ProblemScanKeeps,
} from "./workflow-problem-scan.js";
import type { ViewRead } from "./workflow-view-worker.js";
import { shapePairEdit } from "./shape-pair-edit.js";
import { importedRepeatGeometry } from "./subgraph-lifecycle.js";

export interface WorkflowCommandInput {
  readonly document: WorkflowDocument;
  readonly beforeEdit?: WorkflowDocument;
  readonly completionCommands?: readonly CommandInvocation[];
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly virtualSchemas?: ReadonlyMap<string, NodeSchema>;
  readonly invocation: CommandInvocation;
  readonly typeDisplayNames: SchemaResolver["typeDisplayNames"];
  readonly typeAcceptance: ReturnType<
    NonNullable<SchemaResolver["typeAcceptance"]>
  >;
  readonly locale: string;
  readonly seedControllerEnabled: boolean;
  readonly moveNodesAsideForSubgraphs?: boolean;
  readonly moveReplacementNodes?: boolean;
  readonly graphId: string;
  readonly path: readonly string[];
  readonly dropScene?: Scene;
  readonly groupGeometry?: ReturnType<
    import("@dinkster/core").GroupGeometryResolver
  >;
  readonly diagnostics?: readonly Diagnostic[];
  readonly analyzeEdit?: boolean;
  readonly completeEdit?: boolean;
  readonly numberChainSource?: "person" | "steps";
  readonly keptNumberCauses?: ReadonlyMap<
    string,
    Pick<StoredNumberFix, "before" | "stamp" | "owner">
  >;
  readonly actionSchemasAvailable?: boolean;
  readonly checkNumbers?: boolean;
  readonly checkItems?: boolean;
}
export interface WorkflowEditAnalysis {
  readonly parts: ReturnType<typeof onEditParts>;
  readonly beforeNumberFixes: readonly StoredNumberFix[];
  readonly afterNumberFixes: readonly StoredNumberFix[];
  readonly beforeRuleFixes?: readonly StoredRuleFix[];
  readonly afterRuleFixes?: readonly StoredRuleFix[];
  readonly edit?: {
    readonly invocation: CommandInvocation;
    readonly numberFixes: readonly StoredNumberFix[];
    readonly stepsOutcome?: PressOutcome;
  };
}
export type WorkflowCommandResult = Awaited<
  ReturnType<DocumentCommandEvaluator>
> & {
  readonly analysis?: WorkflowEditAnalysis;
  readonly invocation?: CommandInvocation;
  readonly selection?: Omit<
    NonNullable<ReturnType<typeof planNodeDrop>>,
    "invocation"
  >;
};

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparing =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;

/**
 * Commands, start states, geometry and invariant checks run with captured host measurements.
 * `unanswered` says whether this call has asked the page something it has not answered yet: the caller then
 * discards the result and calls again with the answers, so the call skips work that only refines it.
 */
export async function workflowCommand(
  input: WorkflowCommandInput,
  read?: (query: ViewRead) => unknown,
  scanKeeps?: ProblemScanKeeps,
  unanswered?: () => boolean,
): Promise<WorkflowCommandResult> {
  setLocale(input.locale);
  // Each scan of this call starts from what the one before it remembered.
  let scanKeep = scanKeeps?.prior;
  const scanKeeping: ProblemScanKeeps | undefined = scanKeeps && {
    get prior() {
      return scanKeep;
    },
    out: (keep) => {
      scanKeep = keep;
      scanKeeps.out(keep);
    },
  };
  if (input.beforeEdit !== undefined) {
    const {
      beforeEdit,
      groupGeometry: _groupGeometry,
      dropScene: _dropScene,
      ...current
    } = input;
    const applied = await workflowCommand(
      {
        ...current,
        document: beforeEdit,
        analyzeEdit: false,
        completeEdit: false,
      },
      read,
      scanKeeping,
      unanswered,
    );
    if (!applied.ok) return applied;
    const commandsOf = (
      command: CommandInvocation,
    ): readonly CommandInvocation[] =>
      command.command === "batch" || command.command === "view.navigate"
        ? ((command.params as JsonObject)[
            "invocations"
          ] as unknown as readonly CommandInvocation[])
        : [command];
    const leading = commandsOf(applied.invocation ?? input.invocation);
    const withCompanions = input.completionCommands?.length
      ? {
          ...input.invocation,
          command: "batch",
          params: {
            invocations: [
              ...leading,
              ...input.completionCommands,
            ] as unknown as Json[],
          },
        }
      : input.invocation;
    const completed = await workflowCommand(
      {
        ...current,
        invocation: withCompanions,
        document: beforeEdit,
        analyzeEdit: true,
        completeEdit: true,
      },
      read,
      scanKeeping,
      unanswered,
    );
    if (!completed.ok) return completed;
    const planned =
      completed.analysis?.edit?.invocation ??
      completed.invocation ??
      withCompanions;
    const commands = commandsOf(planned);
    if (
      JSON.stringify(commands.slice(0, leading.length)) !==
      JSON.stringify(leading)
    ) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "command",
            "command.edit.refused",
            "The edit completion no longer matches its accepted command",
          ),
        ],
      };
    }
    if (commands.length === leading.length)
      return {
        ok: true,
        forward: [],
        inverse: [],
        diagnostics: [],
        invocation: input.invocation,
        ...(completed.analysis === undefined
          ? {}
          : { analysis: completed.analysis }),
      };
    // Only the suffix is published. Reapplying the leading command could
    // allocate a second node or move a relative edit twice.
    const invocation: CommandInvocation = {
      ...planned,
      command: "batch",
      params: {
        invocations: commands.slice(leading.length) as unknown as Json[],
      },
    };
    const corrected = await workflowCommand(
      {
        ...current,
        invocation,
        analyzeEdit: false,
        completeEdit: false,
        numberChainSource: "steps",
      },
      read,
      scanKeeping,
      unanswered,
    );
    return {
      ...corrected,
      ...(completed.analysis === undefined
        ? {}
        : { analysis: completed.analysis }),
    };
  }
  const ask = (method: string, args: readonly unknown[]): unknown =>
    read?.({ key: JSON.stringify([method, args]), method, args });
  const base = Object.assign(
    (type: string) =>
      input.virtualSchemas?.get(type) ?? input.schemas.get(type),
    {
      forEditorRole: (role: string) =>
        schemaForEditorRole(input.virtualSchemas?.values() ?? [], role) ??
        schemaForEditorRole(input.schemas.values(), role),
      typeDisplayNames: input.typeDisplayNames,
      typeAcceptance: () => input.typeAcceptance,
    },
  );
  const widgetMeasure: WidgetMeasure = (spec) =>
    ask("widgetMeasure", [spec]) as ReturnType<WidgetMeasure>;
  widgetMeasure.representations = (spec) =>
    ask("representations", [spec]) as ReturnType<
      NonNullable<WidgetMeasure["representations"]>
    >;
  widgetMeasure.unavailable = (spec) => ask("unavailable", [spec]) as boolean;
  const sceneInput = (
    document: WorkflowDocument,
    graphId: string,
  ): BuildSceneInput => {
    const path = input.graphId === graphId ? input.path : [];
    const resolve = documentResolver(document, base);
    return {
      document,
      graphId,
      resolve,
      tokens: defaultTokens,
      measure: (text, role) => (ask("measure", [text, role]) as number) ?? 0,
      widgetMeasure,
      seedControllerEnabled: input.seedControllerEnabled,
      // The page's answers to the measurements stay the same for one call, and its pictures are kept for that call only.
      keepToken: JSON.stringify(["command", input.locale]),
      renderVirtualNode: (node) =>
        ask("virtual", [node]) as ReturnType<
          NonNullable<BuildSceneInput["renderVirtualNode"]>
        >,
      ...(path.length === 0
        ? {}
        : {
            occurrenceView: occurrenceDynamicView(
              document,
              resolve,
              path,
              document.root,
            ),
          }),
      ...(path.length === 0
        ? {}
        : {
            occurrence: {
              owner: {
                instancePath: path.slice(0, -1).map(asNodeId),
                node: asNodeId(path[path.length - 1]!),
              },
              plannerAvailable: false,
            },
          }),
    };
  };
  // One call draws the same document again for each check, and each document after an edit differs from the one before
  // in a few nodes: a document is drawn once, and a new one keeps what its graph's last picture can share.
  const pictures = new WeakMap<WorkflowDocument, Map<string, Scene>>();
  const pictureKeeps = new Map<string, SceneKeep>();
  const picture = (sceneInput: BuildSceneInput): Scene => {
    let drawn = pictures.get(sceneInput.document);
    const known = drawn?.get(sceneInput.graphId);
    if (known !== undefined) return known;
    const { scene, keep } = buildSceneKept(
      sceneInput,
      pictureKeeps.get(sceneInput.graphId),
    );
    if (keep !== undefined) pictureKeeps.set(sceneInput.graphId, keep);
    if (drawn === undefined)
      pictures.set(sceneInput.document, (drawn = new Map()));
    drawn.set(sceneInput.graphId, scene);
    return scene;
  };
  const geometry = commandGeometry(sceneInput, undefined, picture);
  const commands = coreCommandRegistry([], base);
  const start = ownedDocument(input.document);
  const createStore = (document = start) => {
    const store = new DocumentStore(
      document,
      commands,
      0,
      undefined,
      () => ({
        kind: "initial",
        schemaResolverFor: (document) => documentResolver(document, base),
      }),
      undefined,
      geometry.boundaryPositionsFor,
      geometry.nodeHeightFor,
      (document, graphId, only) =>
        measuredGeometry.groupGeometryFor(document, graphId, only),
    );
    // The store owns a frozen copy; compare its immutable edits with that copy.
    const measuredGeometry = commandGeometry(
      sceneInput,
      input.groupGeometry === undefined
        ? undefined
        : {
            document: start,
            graphId: input.graphId,
            items: input.groupGeometry,
          },
      picture,
    );
    return store;
  };
  const dispatch = (
    command: CommandInvocation,
    source = input.numberChainSource ?? "person",
  ) => {
    command = shapePairEdit(
      input.document,
      command,
      documentResolver(input.document, base),
      source,
    );
    if (command.actor !== undefined) {
      const prepared = commands
        .get(command.command)
        ?.prepareForSharedReplay?.(
          input.document,
          command.params,
          {
            kind: "initial",
            schemaResolverFor: (document) => documentResolver(document, base),
          },
          command.actor,
        );
      if (prepared !== undefined) {
        if (!prepared.ok) return { command, result: prepared };
        command = { ...command, params: prepared.params };
      }
    }
    const collectHelpers = (rootEdit: CommandInvocation) => {
      const found = new Map<
        string,
        { graphId: string; nodeId: string; nodes: string[] }[]
      >();
      const visit = (edit: CommandInvocation): void => {
        const params = edit.params as JsonObject | undefined;
        if (edit.command === "batch" && Array.isArray(params?.invocations))
          (params.invocations as unknown as CommandInvocation[]).forEach(visit);
        const plan = params?.plan as JsonObject | undefined;
        if (
          edit.command !== "node.replace" ||
          typeof plan?.graphId !== "string" ||
          typeof plan.nodeId !== "string"
        )
          return;
        const nodes = (
          Array.isArray(plan.createdNodes)
            ? (plan.createdNodes as JsonObject[])
            : []
        ).flatMap((created) =>
          typeof created.nodeId === "string" ? [created.nodeId] : [],
        );
        if (nodes.length > 0 || input.moveReplacementNodes)
          found.set(plan.graphId, [
            ...(found.get(plan.graphId) ?? []),
            { graphId: plan.graphId, nodeId: plan.nodeId, nodes },
          ]);
      };
      visit(rootEdit);
      return found;
    };
    let result = createStore().dispatch(command);
    if (result.ok && unanswered?.() === true) {
      // Collect measurement questions for helper placement in the same round as selective group-membership reads.
      for (const [graphId] of collectHelpers(command)) {
        const preview = picture(sceneInput(result.doc, graphId));
        for (const node of preview.nodes) {
          if (node.source !== undefined) continue;
          for (const item of node.elaborated?.items ?? []) {
            const widget =
              item.kind === "editor"
                ? item.widget
                : item.kind === "input" &&
                    item.spec.hidden !== true &&
                    item.spec.forceInput !== true
                  ? item.spec.widget
                  : undefined;
            if (widget !== undefined) widgetMeasure.unavailable?.(widget);
          }
        }
      }
    }
    // Placement and frame growth measure the drawn result, so they wait for the page's answers.
    if (result.ok && unanswered?.() !== true) {
      const params = command.params as JsonObject;
      if (
        command.command === "import.complete" &&
        params.layout === undefined
      ) {
        const repeatGeometry = importedRepeatGeometry((document, graphId) =>
          CanvasRenderer.sceneWithBodyRegions(
            picture(sceneInput(document, graphId)),
            undefined,
            defaultTokens,
          ),
        );
        const completed = completeIncompleteImport(
          input.document,
          base,
          params.translations as unknown as readonly ComfyTranslation[],
          input.schemas.values(),
          repeatGeometry.layout,
        );
        if (completed.document !== undefined) {
          let placed = repeatGeometry.finish(completed.document);
          placed = initializeBoundaryViews(
            placed,
            geometry.boundaryPositionsFor,
            Object.keys(placed.graphs).filter(
              (id) => input.document.graphs[id] === undefined,
            ),
          ).doc;
          const layout: JsonObject[] = [];
          const record = (
            before: Json | undefined,
            after: Json | undefined,
            path: string[],
          ): void => {
            if (jsonSameValue(before, after)) return;
            // The store initializes a new boundary after the command runs.
            if (
              path.at(-1) !== "boundary" &&
              before !== null &&
              typeof before === "object" &&
              !Array.isArray(before) &&
              after !== null &&
              typeof after === "object" &&
              !Array.isArray(after)
            ) {
              for (const key of new Set([
                ...Object.keys(before),
                ...Object.keys(after),
              ]))
                record(
                  (before as JsonObject)[key],
                  (after as JsonObject)[key],
                  [...path, key],
                );
            } else
              layout.push({
                path,
                ...(after === undefined ? { remove: true } : { value: after }),
              });
          };
          record(
            result.doc.view as unknown as Json,
            placed.view as unknown as Json,
            [],
          );
          if (layout.length > 0) {
            command = { ...command, params: { ...params, layout } };
            result = createStore().dispatch(command);
            if (!result.ok) return { command, result };
          }
        }
      }
      const helpers = collectHelpers(command);
      const growth: CommandInvocation[] = [];
      let placed = result.doc;
      for (const [graphId, groups] of helpers) {
        const nodes = new Set(
          groups.flatMap((group) => [
            ...group.nodes,
            ...(input.moveReplacementNodes ? [group.nodeId] : []),
          ]),
        );
        const next = importedHelperGeometry(
          placed,
          groups,
          picture(sceneInput(placed, graphId)),
          widgetMeasure,
          input.diagnostics,
          input.moveReplacementNodes,
        );
        const positions = Object.fromEntries(
          [...nodes].flatMap((id) => {
            const position = next.view.graphs[graphId]?.nodes[id]?.position;
            return position !== undefined &&
              position !== placed.view.graphs[graphId]?.nodes[id]?.position
              ? [[id, { ...position }]]
              : [];
          }),
        );
        if (Object.keys(positions).length > 0)
          growth.push({ command: "node.move", params: { graphId, positions } });
        placed = next;
      }
      growth.push(
        ...frameEditGeometry(
          input.document,
          placed,
          command,
          sceneInput,
          input.moveNodesAsideForSubgraphs,
          picture,
        ),
      );
      if (growth.length > 0) {
        const leading =
          command.command === "batch"
            ? ((command.params as JsonObject)["invocations"] as readonly Json[])
            : [command as unknown as Json];
        const first = result;
        command = {
          ...command,
          command:
            command.command === "view.setSubgraphFrame"
              ? "view.navigate"
              : "batch",
          params: { invocations: [...leading, ...growth] as unknown as Json[] },
        };
        if (
          command.command === "batch" &&
          growth.every((edit) => edit.command === "node.move")
        ) {
          // Moves change only where nodes stand, so after the edit they leave the document as they would at the end of
          // its batch; only the invariant check after the edit is replaced by the one after the moves.
          const moved = createStore(first.doc).dispatch({
            command: "batch",
            params: { invocations: growth as unknown as Json[] },
            ...(command.actor === undefined ? {} : { actor: command.actor }),
          });
          result = !moved.ok
            ? moved
            : {
                ...first,
                doc: moved.doc,
                forward: [...first.forward, ...moved.forward],
                inverse: [...moved.inverse, ...first.inverse],
                diagnostics: [
                  ...first.diagnostics.filter(
                    (diagnostic) => diagnostic.origin !== "invariant",
                  ),
                  ...moved.diagnostics,
                ],
              };
          if (comparing) {
            const whole = uncounted(() => createStore().dispatch(command));
            if (
              whole.ok !== result.ok ||
              !jsonSameValue(
                whole.diagnostics as unknown as Json,
                result.diagnostics as unknown as Json,
              ) ||
              (whole.ok &&
                result.ok &&
                !jsonSameValue(
                  whole.doc as unknown as Json,
                  result.doc as unknown as Json,
                ))
            )
              throw new Error(
                "Moves applied after an edit differ from the same moves at the end of its batch",
              );
          }
        } else result = createStore().dispatch(command);
      }
    }
    return { command, result };
  };
  // Session history belongs to the caller, not the detached evaluation store.
  const { historyGroup: _historyGroup, ...submitted } = input.invocation;
  let requested = submitted;
  let selection: WorkflowCommandResult["selection"];
  if (requested.command === "node.drop") {
    const params = requested.params as unknown as {
      positions: Parameters<typeof planNodeDrop>[2];
      point: Parameters<typeof planNodeDrop>[3];
    } & NonNullable<Parameters<typeof planNodeDrop>[6]>;
    const scene =
      input.dropScene ?? picture(sceneInput(input.document, input.graphId));
    retainFrameSceneInput(scene, () =>
      sceneInput(input.document, input.graphId),
    );
    let refusal: readonly Diagnostic[] = [];
    const planned = planNodeDrop(
      scene,
      input.document,
      params.positions,
      params.point,
      (candidate, document) => {
        const tx = createTransactionBuilder(document, requested.actor);
        const diagnostics = executeCommand(
          commands.get(candidate.command)!,
          document,
          candidate.params,
          tx,
          {
            kind: "initial",
            schemaResolverFor: () => base,
          },
        );
        if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
          refusal = diagnostics;
          return;
        }
        let stagedScene: Scene | undefined;
        return {
          document: tx.current,
          get scene() {
            return (stagedScene ??= picture(
              sceneInput(tx.current, input.graphId),
            ));
          },
        };
      },
      requested.actor,
      params,
      base,
    );
    if (planned === undefined)
      return {
        ok: false,
        diagnostics:
          refusal.length > 0
            ? refusal
            : [
                diag(
                  "error",
                  "command",
                  "node.drop.refused",
                  "This selection cannot move across this frame boundary.",
                ),
              ],
      };
    const { invocation, ...selected } = planned;
    requested = invocation;
    selection = selected;
  }
  const { command: invocation, result } = dispatch(requested);
  if (!result.ok) return result;
  let analysis: WorkflowEditAnalysis | undefined;
  if (input.analyzeEdit && result.forward.length > 0) {
    if (result.forward.every((operation) => operation.path[0] === "view")) {
      analysis = {
        parts: [],
        beforeNumberFixes: [],
        afterNumberFixes: [],
        ...(invocation === requested
          ? {}
          : { edit: { invocation, numberFixes: [] } }),
      };
      return {
        ok: true,
        forward: result.forward,
        inverse: result.inverse,
        diagnostics: result.diagnostics,
        analysis,
        invocation,
        ...(selection === undefined ? {} : { selection }),
      };
    }
    const schemas =
      input.actionSchemasAvailable === false
        ? new Map<string, NodeSchema>()
        : input.schemas;
    const actionBase = Object.assign((type: string) => schemas.get(type), {
      forEditorRole: (role: string) =>
        schemaForEditorRole(schemas.values(), role),
      typeDisplayNames: input.typeDisplayNames,
      typeAcceptance: () => input.typeAcceptance,
    });
    const reads: Pick<ActionHost, "lookupAnswers" | "fileFacts"> = {
      lookupAnswers: (lookup, args) =>
        read?.({
          key: lookupArgsJson(["lookup", lookup, args], true),
          method: "lookup",
          args: [lookup, args],
        }) as ReturnType<NonNullable<ActionHost["lookupAnswers"]>>,
      fileFacts: (digest) =>
        ask("file", [digest]) as ReturnType<
          NonNullable<ActionHost["fileFacts"]>
        >,
    };
    const unavailable = (): never => {
      throw new Error("A background edit cannot act outside the workflow");
    };
    const host: ActionHost = {
      ...reads,
      commands: coreCommandRegistry([], actionBase),
      schemaResolverFor: (document) => documentResolver(document, actionBase),
      schemaOf: (document, graph, node, path) =>
        documentNodeResolver(document, actionBase)(
          graph,
          node,
          path?.map(asNodeId),
        ),
      lookup: unavailable,
      call: unavailable,
      pick: unavailable,
      ask: unavailable,
      openPicker: unavailable,
      editorFor: unavailable,
      pasteImage: unavailable,
      copy: unavailable,
      download: unavailable,
      queue: unavailable,
      interrupt: unavailable,
      openLink: unavailable,
      random: unavailable,
    };
    const scanned = new WeakMap<
      WorkflowDocument,
      ReturnType<typeof scanWorkflowProblems>
    >();
    const problems = (document: WorkflowDocument) => {
      if (!scanned.has(document))
        scanned.set(
          document,
          scanWorkflowProblems(
            { ...input, schemas, document, numbersOnly: !input.checkItems },
            reads,
            scanKeeping,
          ),
        );
      return scanned.get(document)!;
    };
    const numbers = (document: WorkflowDocument): readonly StoredNumberFix[] =>
      input.checkNumbers
        ? problems(document).fixes.filter(
            (fix): fix is StoredNumberFix => fix.kind === "number",
          )
        : [];
    const rules = (document: WorkflowDocument): readonly StoredRuleFix[] =>
      input.checkItems
        ? problems(document).fixes.filter(
            (fix): fix is StoredRuleFix =>
              fix.kind === "rule" && fix.automaticFix === "itemOutsideList",
          )
        : [];
    analysis = {
      parts: onEditParts(
        input.document,
        result.doc,
        invocation,
        host,
        input.path,
      ),
      beforeNumberFixes: numbers(input.document),
      afterNumberFixes: numbers(result.doc),
      beforeRuleFixes: rules(input.document),
      afterRuleFixes: rules(result.doc),
    };
    if (input.completeEdit) {
      // The action runner plans on the pre-edit document, just as the live
      // session does; the leading command is staged only in its scratch copy.
      let document = input.document;
      const session: ActionSession = {
        get doc() {
          return document;
        },
        allocationActor: invocation.actor,
        dispatch: unavailable,
        onOp: () => () => {},
      };
      let planned = invocation;
      const leadOf = (
        command: CommandInvocation,
      ): readonly CommandInvocation[] =>
        command.command === "batch"
          ? ((command.params as JsonObject)[
              "invocations"
            ] as unknown as readonly CommandInvocation[])
          : [command];
      const stage = (command: CommandInvocation): CommandOutcome => {
        command = { ...invocation, ...command };
        const candidate = dispatch(command, "steps");
        if (candidate.result.ok) planned = candidate.command;
        return candidate.result;
      };
      let numberFixes: readonly StoredNumberFix[] = [];
      const correct = async (
        command: CommandInvocation,
      ): Promise<CommandOutcome> => {
        const candidate = command === invocation ? result : stage(command);
        if (!candidate.ok || candidate.forward.length === 0) return candidate;
        const kept = (fix: StoredNumberFix): boolean => {
          const cause = input.keptNumberCauses?.get(
            JSON.stringify([
              fix.owner.graphId,
              fix.owner.nodeId,
              fix.owner.valueKey,
              fix.stamp,
            ]),
          );
          return fix.before === cause?.before && fix.stamp === cause.stamp;
        };
        const existing = analysis!.beforeNumberFixes.filter(
          (fix) => !kept(fix),
        );
        const numericFixes = (
          command === invocation
            ? analysis!.afterNumberFixes
            : numbers(candidate.doc)
        ).filter(
          (fix) =>
            !kept(fix) &&
            !existing.some(
              (before) =>
                before.stamp === fix.stamp &&
                before.before === fix.before &&
                before.after === fix.after &&
                before.part.graphId === fix.part.graphId &&
                before.part.nodeId === fix.part.nodeId &&
                JSON.stringify(before.part.instancePath) ===
                  JSON.stringify(fix.part.instancePath) &&
                before.valueKey === fix.valueKey,
            ),
        );
        const ruleFixes = (
          command === invocation
            ? (analysis!.afterRuleFixes ?? [])
            : rules(candidate.doc)
        ).filter(
          (fix) =>
            !analysis!.beforeRuleFixes?.some(
              (before) =>
                before.rule === fix.rule &&
                before.cause === fix.cause &&
                before.part.graphId === fix.part.graphId &&
                before.part.nodeId === fix.part.nodeId &&
                JSON.stringify(before.part.instancePath) ===
                  JSON.stringify(fix.part.instancePath),
            ),
        );
        const fixes = [...numericFixes, ...ruleFixes];
        if (fixes.length === 0) {
          document = candidate.doc;
          return candidate;
        }
        let stored: CommandOutcome | undefined;
        const outcome = await applyStoredProblemFixes(session, fixes, host, {
          noWait: true,
          lead: leadOf(command),
          dispatch: (batch) => {
            const result = stage(batch);
            if (result.ok) {
              stored = result;
              numberFixes = numericFixes;
              document = result.doc;
            }
            return result;
          },
        });
        return (
          stored ?? {
            ok: false,
            diagnostics: [
              diag(
                "error",
                "command",
                "problemFix.editRefused",
                outcome.message ?? t("problemFix.workflowChanged"),
              ),
            ],
          }
        );
      };
      let stepsOutcome: PressOutcome | undefined;
      let completed: CommandOutcome | undefined;
      if (analysis.parts.length > 0) {
        stepsOutcome = await runSteps(session, analysis.parts, host, {
          onEdit: true,
          noWait: true,
          lead: leadOf(invocation),
          dispatch: async (batch) => {
            const result = await correct(batch);
            if (result.ok) completed = result;
            return result;
          },
        });
      }
      completed ??= await correct(invocation);
      if (!completed.ok) return completed;
      if (
        planned !== invocation ||
        numberFixes.length > 0 ||
        stepsOutcome !== undefined ||
        invocation !== requested
      )
        analysis = {
          ...analysis,
          edit: {
            invocation: planned,
            numberFixes,
            ...(stepsOutcome === undefined ? {} : { stepsOutcome }),
          },
        };
    }
  }
  return {
    ok: true,
    forward: result.forward,
    inverse: result.inverse,
    diagnostics: result.diagnostics,
    invocation,
    ...(selection === undefined ? {} : { selection }),
    ...(analysis === undefined ? {} : { analysis }),
  };
}
