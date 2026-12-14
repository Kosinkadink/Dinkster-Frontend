import {
  buildGraphConnectivity,
  canonicalTypeIdOf,
  documentNodeResolver,
  documentPrimitiveResolver,
  documentResolver,
  elaborateInterface,
  fileRowPinType,
  occurrenceDynamicView,
  subgraphDefIdOf,
  type NodeId,
  type NodeSchema,
  type SchemaResolver,
  type WorkflowDocument,
} from "@dinkster/core";
import { outputRowKey } from "@dinkster/canvas";
import { problemBoxLineKey, type ProblemBoxRow } from "./problem-box.js";
import type { NodeProblemGroup } from "./problem-display.js";
import {
  listInputActions,
  type ListInputRepair,
} from "./list-input-repairs.js";

export interface ProblemFieldsInput {
  readonly document: WorkflowDocument;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly authoritativeSchemas?: boolean;
  readonly typeAcceptance?: ReturnType<
    NonNullable<SchemaResolver["typeAcceptance"]>
  >;
  readonly groups: readonly NodeProblemGroup[];
}

export interface ProblemFields {
  readonly name: string | undefined;
  readonly rows: readonly (ProblemBoxRow & { readonly record?: string })[];
  readonly parents: readonly (string | undefined)[];
  readonly listRepairs: ReadonlyMap<string, readonly ListInputRepair[]>;
}

/** Field names and actions use the same occurrence interface as the canvas. */
export function problemFields({
  document: doc,
  schemas,
  groups,
  typeAcceptance,
}: ProblemFieldsInput): ReadonlyMap<string, ProblemFields> {
  const resolve = documentResolver(
    doc,
    Object.assign((type: string) => schemas.get(type), {
      typeAcceptance: () => typeAcceptance,
    }),
  );
  const resolveNode = documentNodeResolver(
    doc,
    resolve,
    documentPrimitiveResolver(doc, resolve),
  );
  return new Map(
    groups.map((group) => {
      const graph = doc.graphs[group.graphId];
      const node =
        group.nodeId === undefined ? undefined : graph?.nodes[group.nodeId];
      const schema =
        node === undefined
          ? undefined
          : resolveNode(
              group.graphId,
              node,
              group.instancePath as readonly NodeId[] | undefined,
            );
      const rows: (ProblemBoxRow & { readonly record?: string })[] = [];
      if (schema !== undefined && node !== undefined && graph !== undefined) {
        const occurrence = occurrenceDynamicView(
          doc,
          resolve,
          group.instancePath ?? [],
          group.instancePath?.length ? doc.root : group.graphId,
        );
        const dynamic = occurrence.dynamic.get(node.id);
        const values = occurrence.values.get(node.id);
        const controllers = occurrence.controllers.get(node.id);
        const elaborated = elaborateInterface(
          schema,
          {
            ...node,
            ...(dynamic === undefined ? {} : { dynamic }),
            ...(values === undefined ? {} : { values }),
            ...(controllers === undefined ? {} : { controllers }),
          },
          buildGraphConnectivity(graph)(node.id),
          {
            nodeId: node.id,
            problemRows: new Set(
              group.lines.flatMap((line) =>
                line.row === undefined ? [] : [line.row],
              ),
            ),
          },
        );
        for (const item of elaborated.items) {
          if (item.kind === "input" && item.recordSelectionRows !== undefined) {
            for (const [depth, choice] of item.recordSelectionRows.entries())
              rows.push({
                key:
                  depth === 0
                    ? item.address.port
                    : `$record/${item.spec.id}/${depth}`,
                name: "",
                record: choice.record,
                field: true,
              });
          } else if (item.kind === "input" || item.kind === "output") {
            const type = canonicalTypeIdOf(
              item.kind === "input"
                ? fileRowPinType(item.spec)
                : item.spec.type,
            );
            rows.push({
              key:
                item.kind === "output"
                  ? outputRowKey(item.address.port)
                  : item.address.port,
              name: item.spec.displayName ?? item.spec.id,
              field: item.kind === "input" && item.spec.widget !== undefined,
              ...(item.kind === "input" && item.spec.secret === true
                ? { secret: true }
                : {}),
              ...(type === undefined ? {} : { type }),
            });
          }
        }
      }
      const parents: (string | undefined)[] = [];
      let parentGraph = doc.graphs[doc.root];
      for (const id of group.instancePath ?? []) {
        if (parentGraph === undefined) break;
        const parent = parentGraph.nodes[id];
        if (parent === undefined) break;
        const parentSchema = resolveNode(parentGraph.id, parent);
        const child = subgraphDefIdOf(parent.type);
        const childGraph = child === undefined ? undefined : doc.graphs[child];
        parents.push(
          child === undefined
            ? parent.title || parentSchema?.displayName
            : childGraph?.name || parentSchema?.displayName,
        );
        parentGraph = childGraph;
      }
      const listRepairs = new Map(
        group.lines.map((line) => [
          problemBoxLineKey(line),
          listInputActions(
            doc,
            resolve,
            group.nodeId === undefined
              ? line.diagnostic
              : {
                  ...line.diagnostic,
                  anchor: {
                    ...line.diagnostic.anchor,
                    occurrence: {
                      instancePath: (group.instancePath ??
                        []) as readonly NodeId[],
                      node: group.nodeId as NodeId,
                    },
                  },
                },
          ),
        ]),
      );
      return [
        group.key,
        { name: schema?.displayName, rows, parents, listRepairs },
      ] as const;
    }),
  );
}
