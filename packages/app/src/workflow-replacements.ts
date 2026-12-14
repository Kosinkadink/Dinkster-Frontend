import {
  coreCommandRegistry,
  createReplacementRegistry,
  createTransactionBuilder,
  documentNeedsReplacementRules,
  registerSchemaRules,
  replacementInvocation,
  scanReplacements,
  type CommandInvocation,
  type Diagnostic,
  type Json,
  type NodeReplacePlan,
  type NodeSchema,
  type ReplacementRule,
  type SchemaResolver,
  type WorkflowDocument,
} from "@dinkster/core";

export interface WorkflowReplacementsInput {
  readonly document: WorkflowDocument;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly sources?: ReadonlySet<string>;
  readonly onlyNodes?: ReadonlySet<string>;
  readonly actor?: string | undefined;
  readonly extraRules: readonly {
    readonly layer: "pack" | "core";
    readonly rule: ReplacementRule;
  }[];
  readonly typeDisplayNames: SchemaResolver["typeDisplayNames"];
  readonly typeAcceptance: ReturnType<
    NonNullable<SchemaResolver["typeAcceptance"]>
  >;
}

export interface WorkflowReplacements {
  readonly items: readonly {
    readonly graphId: string;
    readonly nodeId: string;
    readonly terminalType: string;
    readonly plans: readonly NodeReplacePlan[];
    readonly warnings: readonly string[];
  }[];
  readonly invocation: CommandInvocation | undefined;
  readonly diagnostics: readonly Diagnostic[];
}

/** Planning and guarded command recomposition share one captured registry. */
export function workflowReplacements(
  input: WorkflowReplacementsInput,
): WorkflowReplacements {
  const needsSchemaRules =
    input.sources === undefined ||
    documentNeedsReplacementRules(input.document, input.sources, input.schemas);
  if (!needsSchemaRules && input.extraRules.length === 0) {
    return { items: [], diagnostics: [], invocation: undefined };
  }
  const resolve = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames,
    typeAcceptance: () => input.typeAcceptance,
  });
  const registry = createReplacementRegistry();
  const diagnostics = needsSchemaRules
    ? [...registerSchemaRules(registry, input.schemas.values())]
    : [];
  for (const { layer, rule } of input.extraRules)
    diagnostics.push(...registry.register(layer, rule));
  const pending = new Set(
    Object.values(input.document.graphs)
      .flatMap((graph) =>
        Object.values(graph.nodes).map((node) =>
          JSON.stringify([graph.id, node.id]),
        ),
      )
      .filter(
        (key) => input.onlyNodes === undefined || input.onlyNodes.has(key),
      ),
  );
  const items: WorkflowReplacements["items"][number][] = [];
  const invocations: CommandInvocation[] = [];
  const commands = coreCommandRegistry();
  let document = input.document;
  // A join may need its producer or consumer to migrate first. Retry only
  // untouched original nodes; each node keeps the scanner's cycle guards.
  while (pending.size > 0) {
    const scanned = scanReplacements(
      document,
      registry,
      resolve,
      input.schemas.values(),
    ).filter(
      (item) =>
        item.hops.length > 0 &&
        pending.has(JSON.stringify([item.graphId, item.nodeId])),
    );
    if (scanned.length === 0) break;
    const invocation = replacementInvocation(
      scanned,
      document,
      resolve,
      input.schemas.values(),
      input.actor,
    );
    if (invocation === undefined)
      return { items: [], diagnostics, invocation: undefined };
    invocations.push(
      ...(invocation.command === "batch"
        ? (invocation.params as unknown as { invocations: CommandInvocation[] })
            .invocations
        : [invocation]),
    );
    for (const { graphId, nodeId, terminalType, hops } of scanned) {
      pending.delete(JSON.stringify([graphId, nodeId]));
      items.push({
        graphId,
        nodeId,
        terminalType,
        plans: hops.map(({ plan }) => plan),
        warnings: hops.flatMap(({ diagnostics }) =>
          diagnostics
            .filter((entry) => entry.code === "replace.case.warning")
            .map((entry) => entry.message),
        ),
      });
    }
    if (pending.size === 0) break;
    const tx = createTransactionBuilder(document, input.actor);
    const applied = commands
      .get(invocation.command)!
      .run(document, invocation.params as Json, tx, {
        kind: "initial",
        schemaResolverFor: () => resolve,
      });
    if (applied.some((entry) => entry.severity === "error"))
      return {
        items: [],
        diagnostics: [...diagnostics, ...applied],
        invocation: undefined,
      };
    document = tx.current;
  }
  return {
    items,
    diagnostics,
    invocation:
      invocations.length === 0
        ? undefined
        : invocations.length === 1
          ? invocations[0]
          : {
              command: "batch",
              params: { invocations } as unknown as Json,
              ...(input.actor === undefined ? {} : { actor: input.actor }),
            },
  };
}
