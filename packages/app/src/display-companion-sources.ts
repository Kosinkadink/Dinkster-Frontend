import {
  buildGraphConnectivity,
  companionSourcesOf,
  deriveMirrorEstimates,
  documentPrimitiveResolver,
  effectiveWidgetDefault,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  hasPreviewSurface,
  primitiveOf,
  valueKeyOf,
  withPrimitiveValue,
  type CompanionSourceMap,
  type ElaborateOptions,
  type GraphDef,
  type Json,
  type MirrorEstimateMap,
  type NodeId,
  type NodeSchema,
  type WorkflowDocument,
} from "@dinkster/core";
import {
  sameExecutionDocument,
  type ViewRead,
} from "./workflow-view-worker.js";
import { videoInputFacts } from "./video-frames.js";
import { mediaBeforeRun, type MediaBeforeRun } from "./media-before-run.js";
import { anyKindPreviewInput } from "./value-preview.js";

export interface DisplayCompanionInput {
  readonly document: WorkflowDocument | undefined;
  readonly def: GraphDef | undefined;
  readonly instancePath: readonly string[] | undefined;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly authoritativeSchemas?: boolean;
  /** Undefined for in-place frames, whose sources do not use outer scene rows. */
  readonly automaticValues:
    | ReadonlyMap<string, ReadonlyMap<string, Json>>
    | undefined;
  readonly mirrorPreviews?: boolean;
  readonly hasExecution?: boolean;
}

export interface DisplayCompanionResult {
  readonly sources: CompanionSourceMap;
  readonly estimates?: MirrorEstimateMap;
  readonly media?: ReadonlyMap<
    string,
    {
      readonly outputs: ReadonlyMap<string, MediaBeforeRun>;
      readonly input?: MediaBeforeRun;
    }
  >;
}

export interface DisplayCompanionSnapshot extends DisplayCompanionResult {
  readonly pending: boolean;
}

/** Engine refreshes may retain a picture, but authored inputs and drafts may not. */
export function canRetainCompanionDisplay(
  previous: DisplayCompanionInput | undefined,
  current: DisplayCompanionInput,
): boolean {
  return (
    previous !== undefined &&
    previous.document !== undefined &&
    current.document !== undefined &&
    sameExecutionDocument(previous.document, current.document) &&
    previous.mirrorPreviews === current.mirrorPreviews &&
    previous.hasExecution === current.hasExecution &&
    JSON.stringify([previous.def, previous.instancePath]) ===
      JSON.stringify([current.def, current.instancePath])
  );
}

export function displayCompanionSources(
  input: DisplayCompanionInput,
  read?: (query: ViewRead) => unknown,
): DisplayCompanionResult {
  const { document, def, instancePath, automaticValues } = input;
  if (def === undefined) return { sources: new Map() };
  const resolveSchema = (type: string) => input.schemas.get(type);
  const tapDefaults = new Map<string, ReadonlyMap<string, Json | undefined>>();
  let connectivity: ReturnType<typeof buildGraphConnectivity> | undefined;
  let resolvePrimitive:
    | ReturnType<typeof documentPrimitiveResolver>
    | undefined;
  // Dynamic members and primitive fields use the same defaults their own
  // widget draws, including the automatic value selected for this occurrence.
  const tapValueOf = (nodeId: string, inputId: string) => {
    let defaults = tapDefaults.get(nodeId);
    if (defaults === undefined) {
      const resolved = new Map<string, Json | undefined>();
      const node = def.nodes[nodeId];
      let schema = node === undefined ? undefined : resolveSchema(node.type);
      const shape =
        schema && document !== undefined ? primitiveOf(schema) : undefined;
      if (schema !== undefined && shape !== undefined && node !== undefined) {
        resolvePrimitive ??= documentPrimitiveResolver(
          document!,
          resolveSchema,
        );
        const effective = resolvePrimitive(
          def.id,
          node,
          instancePath as readonly NodeId[] | undefined,
        );
        if (effective !== undefined)
          schema = withPrimitiveValue(schema, shape, effective);
      }
      if (node !== undefined && schema !== undefined) {
        const items = elabInputsOf(
          elaborateInterface(
            schema,
            node,
            (connectivity ??= buildGraphConnectivity(def))(node.id),
            { promoteGhosts: false },
          ),
        );
        for (const item of items) {
          if (item.spec.widget === undefined) continue;
          const key = valueKeyOf(item);
          const automatic = automaticValues?.get(nodeId);
          resolved.set(
            key,
            automatic?.has(key)
              ? automatic.get(key)
              : effectiveWidgetDefault(item.spec.widget),
          );
        }
      }
      defaults = resolved;
      tapDefaults.set(nodeId, defaults);
    }
    return defaults.get(inputId);
  };
  const occurrence =
    document === undefined || instancePath === undefined
      ? undefined
      : { document, instancePath };
  const sources = companionSourcesOf(
    def,
    undefined,
    automaticValues === undefined ? undefined : tapValueOf,
    resolveSchema,
    occurrence,
  );
  const fileFacts: ElaborateOptions["fileFacts"] =
    read === undefined
      ? undefined
      : (digest) =>
          read({
            key: JSON.stringify(["file", digest]),
            method: "file",
            args: [digest],
          }) as ReturnType<NonNullable<ElaborateOptions["fileFacts"]>>;
  const estimates =
    input.mirrorPreviews === true
      ? deriveMirrorEstimates(def, resolveSchema, {
          ...(fileFacts === undefined
            ? {}
            : {
                fileFacts,
                inputFacts: (nodeId, inputId) =>
                  videoInputFacts(
                    def,
                    resolveSchema,
                    fileFacts,
                    nodeId,
                    inputId,
                  ),
              }),
          ...(input.hasExecution && read !== undefined
            ? {
                producerValue: (nodeId, outputId, path) =>
                  read({
                    key: JSON.stringify([
                      "producer",
                      nodeId,
                      outputId,
                      path ?? null,
                    ]),
                    method: "producer",
                    args: [nodeId, outputId, path],
                  }) as Json | undefined,
              }
            : {}),
          ...(occurrence === undefined ? {} : { occurrence }),
        })
      : undefined;
  const media = new Map<
    string,
    { outputs: Map<string, MediaBeforeRun>; input?: MediaBeforeRun }
  >();
  if (input.mirrorPreviews === true)
    for (const node of Object.values(def.nodes)) {
      const schema = resolveSchema(node.type);
      if (schema === undefined || !hasPreviewSurface(schema)) continue;
      const outputs = new Map<string, MediaBeforeRun>();
      for (const output of elabOutputsOf(elaborateInterface(schema, node))) {
        if (output.spec.preview !== true) continue;
        const value = mediaBeforeRun(def, resolveSchema, {
          nodeId: node.id,
          outputId: output.address.port,
        });
        if (value !== undefined) outputs.set(output.address.port, value);
      }
      const inputId = anyKindPreviewInput(schema);
      const value =
        inputId === undefined
          ? undefined
          : mediaBeforeRun(def, resolveSchema, { nodeId: node.id, inputId });
      media.set(node.id, {
        outputs,
        ...(value === undefined ? {} : { input: value }),
      });
    }
  return { sources, ...(estimates === undefined ? {} : { estimates }), media };
}
