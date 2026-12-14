import {
  allRowsOf,
  asNodeId,
  buildGraphConnectivity,
  elabInputsOf,
  elaborateInterface,
  effectiveWidgetDefault,
  listCountAnswerKey,
  occurrenceDynamicView,
  occurrenceKey,
  solveOccurrenceTypes,
  subgraphDefIdOf,
  valueKeyOf,
  type CommandInvocation,
  type FormulaContext,
  type Json,
  type OccurrenceSolveOptions,
  type SchemaResolver,
  type WorkflowDocument,
} from "@dinkster/core";

export interface ListCountOffer {
  readonly nodeId: string;
  readonly inputId: string;
  readonly count: number;
  readonly sources: readonly string[];
  readonly limit?: number;
}

export type ListCountState =
  | ListCountOffer
  | {
      readonly nodeId: string;
      readonly inputId: string;
      readonly state: "reading" | "unavailable";
      readonly files: readonly string[];
    };

/** Held metadata can offer a count, but never changes a document by itself. */
export function listCountOffers(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  graphId: string,
  instancePath: readonly string[],
  options: OccurrenceSolveOptions = {},
  acceptField?: (nodeId: string, inputId: string) => boolean,
): readonly ListCountOffer[] {
  return listCountStates(
    document,
    resolve,
    graphId,
    instancePath,
    options,
    acceptField,
  ).filter((state): state is ListCountOffer => "count" in state);
}

/** Pending states follow only the selected files actually read by the count. */
export function listCountStates(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  graphId: string,
  instancePath: readonly string[],
  options: OccurrenceSolveOptions & {
    readonly isReadingFile?: (digest: string) => boolean;
  } = {},
  acceptField?: (nodeId: string, inputId: string) => boolean,
): readonly ListCountState[] {
  const graph = document.graphs[graphId];
  if (graph === undefined) return [];
  const path = instancePath.map(asNodeId);
  let solved: ReturnType<typeof solveOccurrenceTypes>;
  const occurrence = occurrenceDynamicView(
    document,
    resolve,
    path,
    path.length === 0 ? graphId : document.root,
  );
  const connectivity = buildGraphConnectivity(graph);
  const offers: ListCountState[] = [];
  for (const stored of Object.values(graph.nodes)) {
    const schema = resolve(stored.type);
    if (
      schema === undefined ||
      !allRowsOf(schema.body).some(
        (row) => row.kind === "input" && row.listCountOf !== undefined,
      )
    )
      continue;
    const values = occurrence.values.get(stored.id);
    const dynamic = occurrence.dynamic.get(stored.id);
    const controllers = occurrence.controllers.get(stored.id);
    const node = {
      ...stored,
      ...(values === undefined ? {} : { values }),
      ...(dynamic === undefined ? {} : { dynamic }),
      ...(controllers === undefined ? {} : { controllers }),
    };
    const contexts = new Map<string, FormulaContext>();
    const base = connectivity(node.id);
    const inputs = occurrence.inputPorts.get(node.id) ?? [];
    const elaborated = elaborateInterface(
      schema,
      node,
      {
        ...base,
        isInputConnected: (port) => inputs.includes(port),
        inputPorts: () => inputs,
      },
      {
        formulaContexts: contexts,
        ...(options.fileFacts === undefined
          ? {}
          : { fileFacts: options.fileFacts }),
      },
    );
    for (const field of elabInputsOf(elaborated)) {
      if (
        field.spec.listCountOf === undefined ||
        acceptField?.(node.id, valueKeyOf(field)) === false
      )
        continue;
      const prefix = field.address.port.slice(
        0,
        field.address.port.lastIndexOf(".") + 1,
      );
      const source = contexts.get(prefix)?.paths.get(field.spec.listCountOf);
      if (source === undefined) continue;
      solved ??= solveOccurrenceTypes(
        document,
        resolve,
        graphId,
        path,
        options,
      );
      const fact = solved?.listCountFactOf(node.id, "input", source);
      if (fact === undefined) {
        const files = solved?.listCountFilesOf(node.id, "input", source) ?? [];
        if (files.length > 0)
          offers.push({
            nodeId: node.id,
            inputId: valueKeyOf(field),
            files,
            state: files.some(
              (digest) => options.isReadingFile?.(digest) === true,
            )
              ? "reading"
              : "unavailable",
          });
        continue;
      }
      if (fact?.kind !== "estimate") continue;
      const count =
        node.values[valueKeyOf(field)] ??
        (field.spec.widget && effectiveWidgetDefault(field.spec.widget));
      const answer =
        document.view.graphs[graphId]?.nodes[node.id]?.listCountAnswers?.[
          listCountAnswerKey(instancePath, valueKeyOf(field))
        ];
      if (
        (typeof count === "number" && fact.count <= count) ||
        answer === fact.count
      )
        continue;
      const max = field.spec.widget?.options["max"];
      offers.push({
        nodeId: node.id,
        inputId: valueKeyOf(field),
        count: fact.count,
        sources: fact.sources,
        ...(typeof max === "number" && fact.count > max ? { limit: max } : {}),
      });
    }
  }
  return offers;
}

/** Over-limit offers have no action; usable counts and their answers share one undo step. */
export function useListCountEstimate(
  graphId: string,
  instancePath: readonly string[],
  offer: ListCountOffer,
): CommandInvocation | undefined {
  if (offer.limit !== undefined && offer.count > offer.limit) return undefined;
  return {
    command: "batch",
    params: {
      invocations: [
        {
          command:
            instancePath.length === 0
              ? "node.setValue"
              : "occurrence.setListCount",
          params: {
            graphId,
            nodeId: offer.nodeId,
            inputId: offer.inputId,
            value: offer.count,
            ...(instancePath.length === 0 ? {} : { instancePath }),
          },
        },
        {
          command: "view.answerListCountEstimate",
          params: {
            graphId,
            nodeId: offer.nodeId,
            inputId: offer.inputId,
            instancePath,
            count: offer.count,
          },
        },
      ],
    },
  };
}

/** Explicit count edits answer the offer they replace, including promoted fields. */
export function answerListCountValueEdits(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  options: () => OccurrenceSolveOptions,
  invocation: CommandInvocation,
): CommandInvocation {
  const writes: {
    graphId: string;
    nodeId: string;
    inputId: string;
    path?: readonly string[];
  }[] = [];
  const collect = (command: CommandInvocation): void => {
    if (command === null || typeof command !== "object") return;
    const params = command.params as Record<string, Json> | undefined;
    if (command.command === "batch" && Array.isArray(params?.invocations)) {
      for (const child of params.invocations)
        collect(child as unknown as CommandInvocation);
    } else if (
      (command.command === "node.setValue" ||
        command.command === "occurrence.setListCount") &&
      typeof params?.graphId === "string" &&
      typeof params.nodeId === "string" &&
      typeof params.inputId === "string" &&
      typeof params.value === "number"
    ) {
      writes.push({
        graphId: params.graphId,
        nodeId: params.nodeId,
        inputId: params.inputId,
        ...(command.command === "occurrence.setListCount" &&
        Array.isArray(params.instancePath)
          ? { path: params.instancePath as string[] }
          : {}),
      });
    } else if (
      command.command === "node.setValues" &&
      typeof params?.graphId === "string" &&
      typeof params.nodeId === "string" &&
      params.values !== null &&
      typeof params.values === "object" &&
      !Array.isArray(params.values)
    ) {
      for (const [inputId, value] of Object.entries(params.values)) {
        if (typeof value === "number")
          writes.push({
            graphId: params.graphId,
            nodeId: params.nodeId,
            inputId,
          });
      }
    }
  };
  collect(invocation);
  if (writes.length === 0) return invocation;
  const held = options();
  const answers: CommandInvocation[] = [];
  // A field's value is owned by its node or by a subgraph node on the path to it, so a write can answer offers only
  // in the graph it wrote into and in the occurrences seen through the subgraph node it wrote.
  const answerable = (
    graphId: string,
    path: readonly string[],
    ancestors: readonly string[],
  ): boolean =>
    writes.some((write) =>
      write.path !== undefined
        ? write.graphId === graphId &&
          JSON.stringify(write.path) === JSON.stringify(path)
        : write.graphId === graphId ||
          path.some(
            (hop, index) =>
              hop === write.nodeId && ancestors[index] === write.graphId,
          ),
    );
  const visit = (
    graphId: string,
    path: readonly string[],
    ancestors: readonly string[],
  ): void => {
    const graph = document.graphs[graphId];
    if (graph === undefined || ancestors.includes(graphId)) return;
    if (answerable(graphId, path, ancestors)) offersAt(graphId, path);
    for (const node of Object.values(graph.nodes)) {
      const child = subgraphDefIdOf(node.type);
      if (child !== undefined)
        visit(child, [...path, node.id], [...ancestors, graphId]);
    }
  };
  const offersAt = (graphId: string, path: readonly string[]): void => {
    const view = occurrenceDynamicView(document, resolve, path);
    const matches = (nodeId: string, inputId: string): boolean => {
      const owner = view.valueOwners.get(nodeId)?.get(inputId);
      const overridden =
        path.length > 0 &&
        document.occurrenceListCounts?.[
          occurrenceKey({
            instancePath: path.map(asNodeId),
            node: asNodeId(nodeId),
          })
        ]?.counts[inputId] !== undefined;
      return writes.some((write) =>
        write.path !== undefined
          ? write.graphId === graphId &&
            write.nodeId === nodeId &&
            write.inputId === inputId &&
            JSON.stringify(write.path) === JSON.stringify(path)
          : !overridden &&
            write.graphId === (owner?.graphId ?? graphId) &&
            write.nodeId === (owner?.nodeId ?? nodeId) &&
            write.inputId === (owner?.valueKey ?? inputId),
      );
    };
    for (const offer of listCountOffers(
      document,
      resolve,
      graphId,
      path,
      held,
      matches,
    )) {
      answers.push({
        command: "view.answerListCountEstimate",
        params: {
          graphId,
          nodeId: offer.nodeId,
          inputId: offer.inputId,
          instancePath: [...path],
          count: offer.count,
        },
      });
    }
  };
  visit(document.root, [], []);
  if (answers.length === 0) return invocation;
  const params = invocation.params as Record<string, Json> | undefined;
  const invocations =
    invocation.command === "batch" && Array.isArray(params?.invocations)
      ? params.invocations
      : [invocation];
  // Answers refer to the displayed occurrences, which later edits may remove.
  return {
    command: "batch",
    params: { invocations: [...answers, ...invocations] } as unknown as Json,
  };
}
