/**
 * Replacement application: `node.replace` executes a finished
 * NodeReplacePlan as ONE atomic, undoable document transaction.
 *
 * Schema-blind like every core command: PLANNING (schema defaults, port
 * validation, guard evaluation) happened in replace/plan.ts; this command
 * validates the plan against the CURRENT document and applies it verbatim.
 * A stale plan - node gone, type changed, a referenced link/net missing or
 * no longer touching this node - fails whole with diagnostics and applies
 * NOTHING (dispatch discards the transaction on any error). Never a partial
 * migration.
 *
 * What survives on the node: its id (links/nets/view/groups reference it),
 * position, size, title, mode, and ext. Migration plans may add a recoverable
 * source snapshot to ext. What is replaced: type, values
 * (complete explicit set from the plan), controllers, and planned dynamic
 * state. Unmapped dynamic state is dropped. Subgraph boundary
 * bindings on the node follow the plan's boundaryRewires in the same
 * transaction.
 */

import { diag, type Diagnostic } from "../diagnostics.js";
import { canonicalJson, fnv1a64 } from "../compile/hash.js";
import { isComboValue } from "../schema/combo-options.js";
import type { NodeSchema } from "../schema/model.js";
import {
  isNodeBoundaryBinding,
  type ControllerMode,
  type GraphDef,
  type Json,
  type JsonObject,
  type WorkflowDocument,
} from "../format/document.js";
import {
  asNodeId,
  asPortId,
  isExactWidgetTapRef,
  isPortEndpoint,
  isWidgetTapRef,
  samePortRef,
  type PortRef,
} from "../ids.js";
import { graphAllocator } from "./alloc.js";
import { JOIN_COMMANDS } from "./join-commands.js";
import type { CommandDefinition } from "./contract.js";
import {
  REPLACEMENT_MIGRATION_ARCHIVE_EXT_KEY,
  REPLACEMENT_SIGNATURE_EXT_KEY,
  replacementSourceStateHash,
  type NodeReplacePlan,
} from "../replace/plan.js";
import { occurrenceEndpointReferencesDefinition } from "../compile/effective-topology.js";
import {
  pruneNetDisplayState,
  removeAuthoredNetViews,
  removeNetDeliverySuppressions,
  removeProjectedLinkSuppressions,
} from "./occurrence-cleanup.js";
import { boundaryItems, withBoundaryItems } from "../format/document.js";

const err = (code: string, message: string): Diagnostic =>
  diag("error", "command", code, message);

const isObj = (v: Json | undefined): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const dynamicPortHasSelection = (value: Json): boolean =>
  isObj(value) && typeof value.selected === "string";

const dynamicStateHasSelection = (value: Json | undefined): boolean =>
  isObj(value) && Object.values(value).some(dynamicPortHasSelection);

function graphOf(
  doc: WorkflowDocument,
  graphId: Json | undefined,
): GraphDef | undefined {
  return typeof graphId === "string" ? doc.graphs[graphId] : undefined;
}

const isRewire = (
  v: Json,
): v is JsonObject & { link: string; port: string; node?: string } =>
  isObj(v) &&
  typeof v.link === "string" &&
  v.link.length > 0 &&
  typeof v.port === "string" &&
  v.port.length > 0 &&
  (v.node === undefined || (typeof v.node === "string" && v.node.length > 0));
const STRUCTURAL_ID = /^[A-Za-z0-9_-]+$/;
const isLinkRewire = (
  v: Json,
): v is JsonObject & {
  link: string;
  port: string;
  node?: string;
  fromPort?: string;
} =>
  isRewire(v) &&
  (v.fromPort === undefined ||
    (typeof v.fromPort === "string" && v.fromPort.length > 0));
const isNetRewire = (
  v: Json,
): v is JsonObject & {
  net: string;
  port: string;
  node?: string;
  fromPort?: string;
} =>
  isObj(v) &&
  typeof v.net === "string" &&
  v.net.length > 0 &&
  typeof v.port === "string" &&
  v.port.length > 0 &&
  (v.node === undefined || (typeof v.node === "string" && v.node.length > 0)) &&
  (v.fromPort === undefined ||
    (typeof v.fromPort === "string" && v.fromPort.length > 0));
const isTapGuard = (v: Json): v is JsonObject & { link: string; tap: string } =>
  isObj(v) &&
  typeof v.link === "string" &&
  v.link.length > 0 &&
  typeof v.tap === "string" &&
  v.tap.length > 0;
const isTapRewire = (
  v: Json,
): v is JsonObject & {
  link: string;
  tap: string;
  fromTap?: string;
  node?: string;
} =>
  isTapGuard(v) &&
  (v.fromTap === undefined ||
    (typeof v.fromTap === "string" && v.fromTap.length > 0)) &&
  (v.node === undefined || (typeof v.node === "string" && v.node.length > 0));
const isViewRewire = (
  v: Json,
): v is JsonObject & { from: string; to: string; node?: string } =>
  isObj(v) &&
  typeof v.from === "string" &&
  v.from.length > 0 &&
  typeof v.to === "string" &&
  v.to.length > 0 &&
  (v.node === undefined || (typeof v.node === "string" && v.node.length > 0));
const isInputViewRewire = (
  v: Json,
): v is JsonObject & { fromInput: string; input: string } =>
  isObj(v) &&
  typeof v.fromInput === "string" &&
  v.fromInput.length > 0 &&
  typeof v.input === "string" &&
  v.input.length > 0;
const isPortRefJson = (
  v: Json,
): v is JsonObject & { node: string; port: string } =>
  isObj(v) && typeof v.node === "string" && typeof v.port === "string";
const isNetSinks = (
  v: Json,
): v is JsonObject & { net: string; sinks: Json[] } =>
  isObj(v) &&
  typeof v.net === "string" &&
  Array.isArray(v.sinks) &&
  v.sinks.every(isPortRefJson);
const isNetSinkEdit = (
  v: Json,
): v is JsonObject & {
  net: string;
  from: JsonObject & { node: string; port: string };
  to?: JsonObject & { node: string; port: string };
} =>
  isObj(v) &&
  typeof v.net === "string" &&
  v.net.length > 0 &&
  v.from !== undefined &&
  isPortRefJson(v.from) &&
  (v.to === undefined || isPortRefJson(v.to));
const isStringArray = (v: Json | undefined): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isTargetSchemaGuard = (
  v: Json,
): v is JsonObject & { nodeId: string; type: string; schemaHash: string } =>
  isObj(v) &&
  Object.keys(v).length === 3 &&
  typeof v.nodeId === "string" &&
  v.nodeId.length > 0 &&
  typeof v.type === "string" &&
  v.type.length > 0 &&
  !v.type.startsWith("#") &&
  typeof v.schemaHash === "string" &&
  /^[0-9a-f]{16}$/.test(v.schemaHash);
const isBoundaryRewire = (
  v: Json,
): v is JsonObject & {
  item: string;
  side: "input" | "output";
  fromPort: string;
  port: string;
  node?: string;
  alsoIndex?: number;
} =>
  isObj(v) &&
  typeof v.item === "string" &&
  (v.side === "input" || v.side === "output") &&
  typeof v.fromPort === "string" &&
  typeof v.port === "string" &&
  (v.node === undefined || (typeof v.node === "string" && v.node.length > 0)) &&
  (v.alsoIndex === undefined || typeof v.alsoIndex === "number");
const isBoundaryGuard = (
  v: Json,
): v is JsonObject & {
  item: string;
  side: "input" | "output";
  port: string;
  alsoIndex?: number;
  promoted?: boolean;
} =>
  isObj(v) &&
  typeof v.item === "string" &&
  (v.side === "input" || v.side === "output") &&
  typeof v.port === "string" &&
  (v.alsoIndex === undefined || typeof v.alsoIndex === "number") &&
  (v.promoted === undefined || typeof v.promoted === "boolean");
const CONTROLLER_MODES = new Set<ControllerMode>([
  "fixed",
  "increment",
  "decrement",
  "randomize",
]);
const DYNAMIC_STATE_KEYS = new Set([
  "members",
  "memberLabels",
  "seq",
  "selected",
  "options",
]);
const isDynamicPortState = (v: Json): boolean => {
  if (!isObj(v) || Object.keys(v).some((key) => !DYNAMIC_STATE_KEYS.has(key)))
    return false;
  if (
    v.options !== undefined &&
    (!Array.isArray(v.options) || !v.options.every(isComboValue))
  )
    return false;
  if (
    v.members !== undefined &&
    (!Array.isArray(v.members) ||
      !v.members.every(
        (member) => typeof member === "string" && member.length > 0,
      ) ||
      new Set(v.members).size !== v.members.length)
  )
    return false;
  if (
    v.seq !== undefined &&
    (typeof v.seq !== "number" || !Number.isSafeInteger(v.seq) || v.seq < 0)
  )
    return false;
  if (
    v.selected !== undefined &&
    (typeof v.selected !== "string" || v.selected.length === 0)
  )
    return false;
  if (
    v.memberLabels !== undefined &&
    (!isObj(v.memberLabels) ||
      !Object.entries(v.memberLabels).every(
        ([member, label]) =>
          member.length > 0 && typeof label === "string" && label.length > 0,
      ))
  )
    return false;
  return true;
};
const isDynamicScope = (v: Json): v is JsonObject =>
  isObj(v) &&
  Object.entries(v).every(
    ([construct, state]) => construct.length > 0 && isDynamicPortState(state),
  );
const isCreatedNode = (
  v: Json,
): v is JsonObject & {
  nodeId: string;
  localId: string;
  type: string;
  values: JsonObject;
  dynamic?: JsonObject;
  controllers?: JsonObject;
} =>
  isObj(v) &&
  typeof v.nodeId === "string" &&
  v.nodeId.length > 0 &&
  typeof v.localId === "string" &&
  STRUCTURAL_ID.test(v.localId) &&
  typeof v.type === "string" &&
  v.type.length > 0 &&
  !v.type.startsWith("#") &&
  isObj(v.values) &&
  (v.dynamic === undefined || isDynamicScope(v.dynamic)) &&
  (v.controllers === undefined ||
    (isObj(v.controllers) &&
      Object.values(v.controllers).every(
        (mode) =>
          typeof mode === "string" &&
          CONTROLLER_MODES.has(mode as ControllerMode),
      )));
const isStaticEndpoint = (
  v: Json | undefined,
): v is JsonObject & { node: string; port: string } =>
  isObj(v) &&
  Object.keys(v).length === 2 &&
  typeof v.node === "string" &&
  v.node.length > 0 &&
  typeof v.port === "string" &&
  v.port.length > 0;
const isInternalLink = (
  v: Json,
): v is JsonObject & {
  from: JsonObject & { node: string; port: string };
  to: JsonObject & { node: string; port: string };
} =>
  isObj(v) &&
  Object.keys(v).length === 2 &&
  isStaticEndpoint(v.from) &&
  isStaticEndpoint(v.to);
const isMigrationArchive = (
  v: Json,
): v is JsonObject & {
  version: 1;
  historicalInputs: string[];
  node: JsonObject;
  links: JsonObject;
  nets: JsonObject;
  view: JsonObject | null;
  boundary: JsonObject | null;
} =>
  isObj(v) &&
  Object.keys(v).length === 7 &&
  v.version === 1 &&
  isStringArray(v.historicalInputs) &&
  v.historicalInputs.length > 0 &&
  isObj(v.node) &&
  isObj(v.links) &&
  Object.values(v.links).every(isObj) &&
  isObj(v.nets) &&
  Object.values(v.nets).every(isObj) &&
  (v.view === null || isObj(v.view)) &&
  (v.boundary === null || isObj(v.boundary));

const migrationNetProjection = (
  net: Json | undefined,
  nodeId: string,
): Json => {
  if (!isObj(net) || !Array.isArray(net.sinks)) return net ?? null;
  return {
    ...net,
    sinks: net.sinks.filter((sink) => isObj(sink) && sink.node === nodeId),
  };
};

// ---------------------------------------------------------------------------
// node.replace {plan: NodeReplacePlan}
// ---------------------------------------------------------------------------

const nodeReplace: CommandDefinition = {
  id: "node.replace",
  run(doc, params, tx, context) {
    if (!isObj(params) || !isObj(params.plan))
      return [
        err(
          "params.invalid",
          "node.replace: params must be {plan: NodeReplacePlan}",
        ),
      ];
    const p = params.plan;
    if (p.outputJoins !== undefined) {
      if (
        !isObj(p.outputJoins) ||
        p.outputJoins.graphId !== p.graphId ||
        p.outputJoins.nodeId !== p.nodeId
      )
        return [
          err(
            "params.invalid",
            "The replacement and its joined wires must belong to the same node.",
          ),
        ];
      const joined = JOIN_COMMANDS[0]!.run(
        doc,
        { plan: p.outputJoins },
        tx,
        context,
      );
      if (joined.some((diagnostic) => diagnostic.severity === "error"))
        return joined;
      const { outputJoins: _joins, ...replacement } = p;
      return [
        ...joined,
        ...nodeReplace.run(tx.current, { plan: replacement }, tx, context),
      ];
    }
    const planHasDynamicSelection =
      dynamicStateHasSelection(p.dynamic) ||
      (Array.isArray(p.createdNodes) &&
        p.createdNodes.some(
          (created) =>
            isObj(created) && dynamicStateHasSelection(created.dynamic),
        ));
    const selectedTargetTypes = new Map<string, string>();
    if (
      dynamicStateHasSelection(p.dynamic) &&
      typeof p.nodeId === "string" &&
      typeof p.to === "string"
    )
      selectedTargetTypes.set(p.nodeId, p.to);
    if (Array.isArray(p.createdNodes)) {
      for (const created of p.createdNodes) {
        if (
          isObj(created) &&
          dynamicStateHasSelection(created.dynamic) &&
          typeof created.nodeId === "string" &&
          typeof created.type === "string"
        )
          selectedTargetTypes.set(created.nodeId, created.type);
      }
    }
    const targetSchemaGuards =
      Array.isArray(p.targetSchemaGuards) &&
      p.targetSchemaGuards.every(isTargetSchemaGuard)
        ? (p.targetSchemaGuards as readonly (JsonObject & {
            nodeId: string;
            type: string;
            schemaHash: string;
          })[])
        : undefined;
    const targetSchemaGuardsValid =
      targetSchemaGuards !== undefined &&
      targetSchemaGuards.length === selectedTargetTypes.size &&
      new Set(targetSchemaGuards.map((guard) => guard.nodeId)).size ===
        targetSchemaGuards.length &&
      targetSchemaGuards.every(
        (guard) => selectedTargetTypes.get(guard.nodeId) === guard.type,
      );
    if (
      typeof p.graphId !== "string" ||
      typeof p.nodeId !== "string" ||
      typeof p.from !== "string" ||
      typeof p.to !== "string" ||
      (p.targetSignature !== undefined &&
        (typeof p.targetSignature !== "string" ||
          p.targetSignature.length === 0 ||
          p.from !== p.to ||
          p.sourceStateGuard === undefined)) ||
      !isObj(p.values) ||
      !Array.isArray(p.inputRewires) ||
      !p.inputRewires.every(isLinkRewire) ||
      (p.tapRewires !== undefined &&
        !(Array.isArray(p.tapRewires) && p.tapRewires.every(isTapRewire))) ||
      (p.inputViewRewires !== undefined &&
        !(
          Array.isArray(p.inputViewRewires) &&
          p.inputViewRewires.every(isInputViewRewire)
        )) ||
      (p.dropInputViews !== undefined && !isStringArray(p.dropInputViews)) ||
      !Array.isArray(p.outputRewires) ||
      !p.outputRewires.every(isLinkRewire) ||
      (p.tapGuards !== undefined &&
        !(Array.isArray(p.tapGuards) && p.tapGuards.every(isTapGuard))) ||
      (p.viewRewires !== undefined &&
        !(Array.isArray(p.viewRewires) && p.viewRewires.every(isViewRewire))) ||
      !isStringArray(p.dropLinks) ||
      !Array.isArray(p.netSourceRewires) ||
      !p.netSourceRewires.every(isNetRewire) ||
      !Array.isArray(p.netSinks) ||
      !p.netSinks.every(isNetSinks) ||
      (p.netSinkEdits !== undefined &&
        !(
          Array.isArray(p.netSinkEdits) && p.netSinkEdits.every(isNetSinkEdit)
        )) ||
      !isStringArray(p.dropNets) ||
      (p.dynamic !== undefined && !isDynamicScope(p.dynamic)) ||
      (p.sourceStateGuard !== undefined &&
        typeof p.sourceStateGuard !== "string") ||
      (p.targetSchemaGuards !== undefined && !targetSchemaGuardsValid) ||
      (planHasDynamicSelection && p.targetSchemaGuards === undefined) ||
      (p.controllers !== undefined && !isObj(p.controllers)) ||
      (p.migrationArchive !== undefined &&
        !isMigrationArchive(p.migrationArchive)) ||
      (p.migrationGuard !== undefined &&
        (!isMigrationArchive(p.migrationGuard) ||
          p.migrationArchive === undefined)) ||
      (p.migrationArchive !== undefined && p.createdNodes === undefined) ||
      (p.migrationFallback !== undefined && p.migrationFallback !== true) ||
      (p.migrationFallback === true && p.migrationArchive === undefined) ||
      (p.migrationArchive === undefined &&
        (p.inputViewRewires !== undefined || p.dropInputViews !== undefined)) ||
      (p.boundaryRewires !== undefined &&
        !(
          Array.isArray(p.boundaryRewires) &&
          p.boundaryRewires.every(isBoundaryRewire)
        )) ||
      (p.boundaryGuard !== undefined &&
        !(
          Array.isArray(p.boundaryGuard) &&
          p.boundaryGuard.every(isBoundaryGuard)
        )) ||
      (p.createdNodes !== undefined &&
        !(
          Array.isArray(p.createdNodes) && p.createdNodes.every(isCreatedNode)
        )) ||
      (p.links !== undefined &&
        !(Array.isArray(p.links) && p.links.every(isInternalLink)))
    )
      return [err("params.invalid", "node.replace: malformed plan")];

    const def = graphOf(doc, p.graphId);
    if (!def)
      return [
        err("graph.missing", `node.replace: unknown graph '${p.graphId}'`),
      ];
    const node = def.nodes[p.nodeId];
    if (!node)
      return [
        err(
          "node.missing",
          `node.replace: no node '${p.nodeId}' in '${p.graphId}'`,
        ),
      ];
    const nodeId = p.nodeId;
    if (
      Object.values(doc.occurrenceTopologies ?? {}).some(
        (topology) =>
          topology.bodyGraph === p.graphId &&
          Object.values(topology.links).some((link) =>
            [link.from, link.to].some((endpoint) =>
              occurrenceEndpointReferencesDefinition(
                endpoint,
                p.graphId as string,
                p.nodeId as string,
              ),
            ),
          ),
      )
    )
      return [
        err(
          "occurrence.topology.definitionReferenced",
          `node.replace: occurrence-local topology references node '${p.nodeId}'`,
        ),
      ];
    // THE staleness guard: the plan was computed against this exact type.
    if (node.type !== p.from)
      return [
        err(
          "replace.stale",
          `node.replace: node '${p.nodeId}' is '${node.type}', plan expected '${p.from}'`,
        ),
      ];

    if (
      p.sourceStateGuard !== undefined &&
      replacementSourceStateHash(def, node) !== p.sourceStateGuard
    )
      return [
        err(
          "replace.stale",
          `node.replace: source state of '${p.nodeId}' changed since planning`,
        ),
      ];

    if (p.targetSignature !== undefined && context.kind === "initial") {
      if (context.schemaResolverFor === undefined)
        return [
          err(
            "replace.schemaAuthorityUnavailable",
            "node.replace: trusted schema authority is unavailable for a signed migration",
          ),
        ];
      if (context.schemaResolverFor(doc)(p.to)?.signature !== p.targetSignature)
        return [
          err(
            "replace.stale",
            `node.replace: target signature for '${p.nodeId}' changed since planning`,
          ),
        ];
    }

    if (targetSchemaGuards !== undefined) {
      if (context.kind === "initial") {
        if (context.schemaResolverFor === undefined)
          return [
            err(
              "replace.schemaAuthorityUnavailable",
              "node.replace: trusted schema authority is unavailable for a dynamic replacement target",
            ),
          ];
        const resolve = context.schemaResolverFor(doc);
        const schemaHashes = new Map<NodeSchema, string>();
        for (const guard of targetSchemaGuards) {
          const schema = resolve(guard.type);
          if (schema === undefined)
            return [
              err(
                "replace.stale",
                `node.replace: target schema for '${guard.nodeId}' changed since planning`,
              ),
            ];
          let hash = schemaHashes.get(schema);
          if (hash === undefined) {
            const {
              replacements: _replacements,
              importRules: _importRules,
              ...targetSurface
            } = schema;
            hash = fnv1a64(canonicalJson(targetSurface));
            schemaHashes.set(schema, hash);
          }
          if (hash !== guard.schemaHash)
            return [
              err(
                "replace.stale",
                `node.replace: target schema for '${guard.nodeId}' changed since planning`,
              ),
            ];
        }
      }
    }

    const migrationArchive =
      (p.migrationGuard ?? p.migrationArchive) === undefined
        ? undefined
        : ((p.migrationGuard ?? p.migrationArchive) as JsonObject & {
            historicalInputs: string[];
            node: JsonObject;
            links: JsonObject;
            nets: JsonObject;
            view: JsonObject | null;
            boundary: JsonObject | null;
          });
    if (migrationArchive !== undefined) {
      const currentLinks = Object.fromEntries(
        Object.keys(migrationArchive.links).map((id) => [
          id,
          def.links[id] ?? null,
        ]),
      );
      const droppedNets = new Set(p.dropNets);
      const currentNets = Object.fromEntries(
        Object.keys(migrationArchive.nets).map((id) => [
          id,
          droppedNets.has(id)
            ? ((def.nets[id] as unknown as Json | undefined) ?? null)
            : migrationNetProjection(
                def.nets[id] as unknown as Json | undefined,
                nodeId,
              ),
        ]),
      );
      const archivedNets = Object.fromEntries(
        Object.entries(migrationArchive.nets).map(([id, net]) => [
          id,
          droppedNets.has(id) ? net : migrationNetProjection(net, nodeId),
        ]),
      );
      const historicalInputs = new Set(migrationArchive.historicalInputs);
      const newHistoricalLink = Object.values(def.links).some(
        (link) =>
          !Object.hasOwn(migrationArchive.links, link.id) &&
          ((isPortEndpoint(link.to) &&
            link.to.node === p.nodeId &&
            historicalInputs.has(link.to.port)) ||
            (isWidgetTapRef(link.from) &&
              link.from.node === p.nodeId &&
              historicalInputs.has(link.from.tap))),
      );
      const newHistoricalNet = Object.values(def.nets).some(
        (net) =>
          !Object.hasOwn(migrationArchive.nets, net.id) &&
          net.sinks.some(
            (sink) => sink.node === p.nodeId && historicalInputs.has(sink.port),
          ),
      );
      if (
        newHistoricalLink ||
        newHistoricalNet ||
        canonicalJson(node as unknown as Json) !==
          canonicalJson(migrationArchive.node) ||
        canonicalJson(currentLinks as unknown as Json) !==
          canonicalJson(migrationArchive.links) ||
        canonicalJson(currentNets as unknown as Json) !==
          canonicalJson(archivedNets as unknown as Json) ||
        canonicalJson(
          (doc.view.graphs[p.graphId]?.nodes[p.nodeId] ??
            null) as unknown as Json,
        ) !== canonicalJson(migrationArchive.view)
      )
        return [
          err(
            "replace.stale",
            `node.replace: archived migration state for '${p.nodeId}' changed since planning`,
          ),
        ];
    }

    const createdNodes = (p.createdNodes ?? []) as ReadonlyArray<{
      nodeId: string;
      localId: string;
      type: string;
      values: JsonObject;
      dynamic?: JsonObject;
      controllers?: JsonObject;
    }>;
    const localIds = new Set<string>();
    const helperIds = new Set<string>();
    const graphHasId = (id: string): boolean =>
      def.nodes[id] !== undefined ||
      def.links[id] !== undefined ||
      def.nets[id] !== undefined ||
      def.reroutes[id] !== undefined;
    for (const created of createdNodes) {
      if (localIds.has(created.localId) || helperIds.has(created.nodeId))
        return [
          err(
            "params.invalid",
            `node.replace: duplicate helper '${created.localId}'`,
          ),
        ];
      localIds.add(created.localId);
      helperIds.add(created.nodeId);
      if (graphHasId(created.nodeId))
        return [
          err(
            "replace.stale",
            `node.replace: helper node id '${created.nodeId}' is no longer available`,
          ),
        ];
      if (created.nodeId !== `${p.nodeId}:${created.localId}`)
        return [
          err(
            "params.invalid",
            `node.replace: helper node id '${created.nodeId}' is not derived from its local id`,
          ),
        ];
    }
    const allowedNodes = new Set([p.nodeId, ...helperIds]);
    for (const rewire of [
      ...p.inputRewires,
      ...p.outputRewires,
      ...p.netSourceRewires,
      ...(p.tapRewires ?? []),
      ...(p.viewRewires ?? []),
      ...(p.boundaryRewires ?? []),
    ]) {
      if (rewire.node !== undefined && !allowedNodes.has(rewire.node))
        return [
          err(
            "params.invalid",
            `node.replace: rewire destination '${rewire.node}' is not the primary or a planned helper`,
          ),
        ];
    }
    for (const rewire of p.tapRewires ?? []) {
      if (!(p.tapGuards ?? []).some((guard) => guard.link === rewire.link))
        return [
          err(
            "params.invalid",
            `node.replace: widget tap rewire '${rewire.link}' has no source guard`,
          ),
        ];
    }
    const hasNetSinkEdits = p.netSinkEdits !== undefined;
    const netSinkEdits = (p.netSinkEdits ?? []) as unknown as ReadonlyArray<{
      net: string;
      from: PortRef;
      to?: PortRef;
    }>;
    const editsByNet = new Map<
      string,
      Array<{ net: string; from: PortRef; to?: PortRef }>
    >();
    for (const edit of netSinkEdits) {
      if (
        edit.from.node !== p.nodeId ||
        (edit.to !== undefined && !allowedNodes.has(edit.to.node))
      )
        return [
          err(
            "params.invalid",
            "node.replace: net sink edit is not owned by the primary or a planned helper",
          ),
        ];
      const update = (
        p.netSinks as unknown as ReadonlyArray<{ net: string }>
      ).some(({ net }) => net === edit.net);
      if (!update)
        return [
          err(
            "params.invalid",
            `node.replace: net sink edit references unplanned net '${edit.net}'`,
          ),
        ];
      const edits = editsByNet.get(edit.net) ?? [];
      edits.push(edit);
      editsByNet.set(edit.net, edits);
    }
    for (const update of p.netSinks as unknown as ReadonlyArray<{
      net: string;
      sinks: PortRef[];
    }>) {
      if (!hasNetSinkEdits) continue;
      const edits = editsByNet.get(update.net) ?? [];
      const sources =
        def.nets[update.net]?.sinks.filter((sink) => sink.node === p.nodeId) ??
        [];
      if (
        sources.length !== edits.length ||
        sources.some((sink, index) => !samePortRef(sink, edits[index]!.from))
      )
        return [
          err(
            "replace.stale",
            `node.replace: net '${update.net}' no longer has the planned sinks of '${p.nodeId}'`,
          ),
        ];
      const expected = update.sinks.filter((sink) =>
        allowedNodes.has(sink.node),
      );
      const actual = edits
        .filter((edit) => edit.to !== undefined)
        .map((edit) => edit.to!);
      if (
        actual.length !== expected.length ||
        actual.some((sink, index) => !samePortRef(sink, expected[index]!))
      )
        return [
          err(
            "params.invalid",
            `node.replace: net sink edits disagree with planned net '${update.net}'`,
          ),
        ];
    }
    const internalLinks = (p.links ?? []) as ReadonlyArray<{
      from: JsonObject & { node: string; port: string };
      to: JsonObject & { node: string; port: string };
    }>;
    for (const internal of internalLinks) {
      if (
        !allowedNodes.has(internal.from.node) ||
        !allowedNodes.has(internal.to.node)
      )
        return [
          err(
            "params.invalid",
            "node.replace: internal link endpoint is not the primary or a planned helper",
          ),
        ];
    }

    // Validate every referenced link/net still exists AND still touches this
    // node on the expected side - anything else means the plan is stale.
    for (const r of p.inputRewires) {
      const link = def.links[r.link];
      if (
        !link ||
        !isPortEndpoint(link.to) ||
        link.to.node !== p.nodeId ||
        (r.fromPort !== undefined && link.to.port !== r.fromPort)
      )
        return [
          err(
            "replace.stale",
            `node.replace: link '${r.link}' no longer feeds the planned input of node '${p.nodeId}'`,
          ),
        ];
    }
    for (const r of p.outputRewires) {
      const link = def.links[r.link];
      if (
        !link ||
        !isPortEndpoint(link.from) ||
        link.from.node !== p.nodeId ||
        (r.fromPort !== undefined && link.from.port !== r.fromPort)
      )
        return [
          err(
            "replace.stale",
            `node.replace: link '${r.link}' no longer leaves the planned output of node '${p.nodeId}'`,
          ),
        ];
    }
    for (const r of p.tapRewires ?? []) {
      const link = def.links[r.link];
      if (
        !link ||
        !isExactWidgetTapRef(link.from) ||
        link.from.node !== p.nodeId ||
        (r.fromTap !== undefined && link.from.tap !== r.fromTap)
      )
        return [
          err(
            "replace.stale",
            `node.replace: link '${r.link}' no longer leaves the planned widget tap of node '${p.nodeId}'`,
          ),
        ];
    }
    for (const guard of p.tapGuards ?? []) {
      const link = def.links[guard.link];
      if (
        !link ||
        !isExactWidgetTapRef(link.from) ||
        link.from.node !== p.nodeId ||
        link.from.tap !== guard.tap
      )
        return [
          err(
            "replace.stale",
            `node.replace: link '${guard.link}' no longer leaves widget tap '${p.nodeId}.${guard.tap}'`,
          ),
        ];
    }
    for (const id of p.dropLinks) {
      if (!def.links[id])
        return [err("replace.stale", `node.replace: link '${id}' is gone`)];
    }
    for (const r of p.netSourceRewires) {
      const net = def.nets[r.net];
      if (
        !net ||
        net.source.node !== p.nodeId ||
        (r.fromPort !== undefined && net.source.port !== r.fromPort)
      )
        return [
          err(
            "replace.stale",
            `node.replace: net '${r.net}' is no longer sourced from the planned output of '${p.nodeId}'`,
          ),
        ];
    }
    const netSinkUpdates = p.netSinks as unknown as ReadonlyArray<{
      net: string;
      sinks: PortRef[];
    }>;
    const ownedSinkNodes =
      p.createdNodes === undefined
        ? undefined
        : new Set([nodeId, ...createdNodes.map((created) => created.nodeId)]);
    for (const s of netSinkUpdates) {
      if (!def.nets[s.net])
        return [err("replace.stale", `node.replace: net '${s.net}' is gone`)];
    }
    for (const id of p.dropNets) {
      if (!def.nets[id])
        return [err("replace.stale", `node.replace: net '${id}' is gone`)];
    }
    // Boundary rewires must still bind THIS node at the exact planned port;
    // a changed boundary makes the plan stale.
    const boundaryRewires = (p.boundaryRewires ?? []) as NonNullable<
      NodeReplacePlan["boundaryRewires"]
    >;
    for (const r of boundaryRewires) {
      const items =
        r.side === "input"
          ? boundaryItems(def.boundary, "inputs")
          : boundaryItems(def.boundary, "outputs");
      const item = items?.find((i) => i.id === r.item);
      const b =
        r.alsoIndex === undefined
          ? item?.binds
          : item?.alsoBinds?.[r.alsoIndex];
      if (!b || b.kind !== "port" || b.node !== p.nodeId)
        return [
          err(
            "replace.stale",
            `node.replace: boundary ${r.side} '${r.item}' no longer binds the planned port of '${p.nodeId}'`,
          ),
        ];
      if (b.port !== r.fromPort)
        return [
          err(
            "replace.stale",
            `node.replace: boundary ${r.side} '${r.item}' now binds '${p.nodeId}.${b.port}', not the planned '${p.nodeId}.${r.fromPort}'`,
          ),
        ];
    }
    // Boundary guard: the CURRENT boundary must hold exactly the bindings of
    // this node the plan was computed from - including identity-mapped
    // bindings no rewire touches and the promoted flags. A binding added,
    // retargeted, or (un)promoted since planning invalidates the plan even
    // when every listed rewire still checks out above.
    {
      const guard = (p.boundaryGuard ?? []) as NonNullable<
        NodeReplacePlan["boundaryGuard"]
      >;
      // JSON tuple encoding: injective for ANY component strings (raw
      // separator chars in an id/port can never collide two entries).
      const guardKey = (
        g: NonNullable<NodeReplacePlan["boundaryGuard"]>[number],
      ): string =>
        JSON.stringify([
          g.side,
          g.item,
          g.alsoIndex ?? null,
          g.port,
          g.promoted === true,
        ]);
      const stale = err(
        "replace.stale",
        `node.replace: the subgraph boundary bindings of '${p.nodeId}' changed since planning`,
      );
      const current: string[] = [];
      for (const item of boundaryItems(def.boundary, "inputs") ?? []) {
        if (item.binds.node === p.nodeId) {
          if (item.binds.kind !== "port") return [stale];
          current.push(
            guardKey({
              item: item.id,
              side: "input",
              port: item.binds.port,
              ...(item.promoted === true ? { promoted: true } : {}),
            }),
          );
        }
        for (const [i, a] of (item.alsoBinds ?? []).entries()) {
          if (a.node !== p.nodeId) continue;
          if (a.kind !== "port") return [stale];
          current.push(
            guardKey({
              item: item.id,
              side: "input",
              port: a.port,
              alsoIndex: i,
            }),
          );
        }
      }
      for (const item of boundaryItems(def.boundary, "outputs") ?? []) {
        if (item.binds.node === p.nodeId) {
          if (item.binds.kind !== "port") return [stale];
          current.push(
            guardKey({ item: item.id, side: "output", port: item.binds.port }),
          );
        }
      }
      // Sorted element-wise comparison keeps multiplicity: two snapshots
      // with the same key SET but different counts are still a mismatch.
      const expected = guard.map(guardKey).sort();
      const actual = current.sort();
      if (
        actual.length !== expected.length ||
        actual.some((k, i) => k !== expected[i])
      )
        return [stale];
    }

    const graphId = p.graphId;

    // -- Created helpers -----------------------------------------------------
    // Geometry is intentionally executor-owned: helpers form a stable column
    // 320px right of the primary, spaced 180px in declaration order.
    const primaryPosition = doc.view.graphs[graphId]?.nodes[p.nodeId]
      ?.position ?? { x: 0, y: 0 };
    if (createdNodes.length > 0 && doc.view.graphs[graphId] === undefined)
      tx.set(["view", "graphs", graphId], { nodes: {} });
    createdNodes.forEach((created, index) => {
      tx.set(["graphs", graphId, "nodes", created.nodeId], {
        id: created.nodeId,
        type: created.type,
        values: created.values,
        ...(created.dynamic !== undefined ? { dynamic: created.dynamic } : {}),
        ...(created.controllers !== undefined
          ? { controllers: created.controllers }
          : {}),
      });
      tx.set(["view", "graphs", graphId, "nodes", created.nodeId], {
        position: {
          x: primaryPosition.x + 320,
          y: primaryPosition.y + index * 180,
        },
      });
    });

    // -- The node itself ------------------------------------------------------
    tx.set(["graphs", graphId, "nodes", p.nodeId, "type"], p.to);
    tx.set(["graphs", graphId, "nodes", p.nodeId, "values"], p.values);
    if (p.dynamic !== undefined) {
      tx.set(["graphs", graphId, "nodes", p.nodeId, "dynamic"], p.dynamic);
    } else if (node.dynamic !== undefined) {
      tx.remove(["graphs", graphId, "nodes", p.nodeId, "dynamic"]);
    }
    if (p.controllers !== undefined) {
      tx.set(
        ["graphs", graphId, "nodes", p.nodeId, "controllers"],
        p.controllers,
      );
    } else if (node.controllers !== undefined) {
      tx.remove(["graphs", graphId, "nodes", p.nodeId, "controllers"]);
    }
    if (migrationArchive !== undefined || p.targetSignature !== undefined) {
      tx.set(["graphs", graphId, "nodes", p.nodeId, "ext"], {
        ...(node.ext ?? {}),
        ...(migrationArchive === undefined
          ? {}
          : { [REPLACEMENT_MIGRATION_ARCHIVE_EXT_KEY]: p.migrationArchive! }),
        ...(p.targetSignature === undefined
          ? {}
          : {
              [REPLACEMENT_SIGNATURE_EXT_KEY]: {
                type: p.to,
                signature: p.targetSignature,
                environmentSignature:
                  doc.environment?.nodes[p.from]?.signature ?? null,
              },
            }),
      });
    }

    // -- Connections ----------------------------------------------------------
    for (const r of p.inputRewires) {
      if (r.node !== undefined)
        tx.set(["graphs", graphId, "links", r.link, "to", "node"], r.node);
      tx.set(["graphs", graphId, "links", r.link, "to", "port"], r.port);
    }
    for (const r of p.outputRewires) {
      if (r.node !== undefined)
        tx.set(["graphs", graphId, "links", r.link, "from", "node"], r.node);
      tx.set(["graphs", graphId, "links", r.link, "from", "port"], r.port);
    }
    for (const r of p.tapRewires ?? []) {
      if (r.node !== undefined)
        tx.set(["graphs", graphId, "links", r.link, "from", "node"], r.node);
      tx.set(["graphs", graphId, "links", r.link, "from", "tap"], r.tap);
    }
    for (const id of new Set(p.dropLinks)) {
      removeProjectedLinkSuppressions(graphId, id, tx);
      tx.remove(["graphs", graphId, "links", id]);
    }
    for (const r of p.netSourceRewires) {
      if (r.node !== undefined)
        tx.set(["graphs", graphId, "nets", r.net, "source", "node"], r.node);
      tx.set(["graphs", graphId, "nets", r.net, "source", "port"], r.port);
    }
    for (const s of netSinkUpdates) {
      const before = tx.current.graphs[graphId]!.nets[s.net]!.sinks;
      let sinks = [...s.sinks];
      if (ownedSinkNodes !== undefined) {
        const edits = editsByNet.get(s.net) ?? [];
        if (hasNetSinkEdits) {
          sinks = [...before];
          for (const edit of edits) {
            const index = sinks.findIndex((sink) =>
              samePortRef(sink, edit.from),
            );
            if (edit.to === undefined) sinks.splice(index, 1);
            else sinks[index] = edit.to;
          }
        } else {
          const planned = s.sinks.filter((sink) =>
            ownedSinkNodes.has(sink.node),
          );
          let plannedIndex = 0;
          sinks = before.flatMap((sink) => {
            if (!ownedSinkNodes.has(sink.node)) return [sink];
            const replacement = planned[plannedIndex++];
            return replacement === undefined ? [] : [replacement];
          });
          sinks.push(...planned.slice(plannedIndex));
        }
      }
      const removed = before.filter(
        (sink) =>
          !sinks.some((kept) => samePortRef(sink, kept as unknown as PortRef)),
      );
      if (removed.length > 0) {
        removeNetDeliverySuppressions(graphId, s.net, removed, tx);
        removeAuthoredNetViews(
          tx,
          (position) =>
            position.graphId === graphId &&
            position.netId === s.net &&
            position.role === "sink" &&
            removed.some((sink) => samePortRef(position.to, sink)),
        );
      }
      tx.set(
        ["graphs", graphId, "nets", s.net, "sinks"],
        sinks as unknown as Json,
      );
    }
    for (const id of new Set(p.dropNets)) {
      removeNetDeliverySuppressions(graphId, id, undefined, tx);
      tx.remove(["graphs", graphId, "nets", id]);
      removeAuthoredNetViews(
        tx,
        (position) => position.graphId === graphId && position.netId === id,
      );
      pruneNetDisplayState(graphId, id, tx);
    }

    if (
      (p.inputViewRewires?.length ?? 0) > 0 ||
      (p.dropInputViews?.length ?? 0) > 0
    ) {
      const current = doc.view.graphs[graphId]?.nodes[p.nodeId]?.views ?? {};
      const next = { ...current };
      const moved = (p.inputViewRewires ?? []).map((rewire) => ({
        input: rewire.input,
        view: current[rewire.fromInput],
      }));
      for (const input of [
        ...(p.inputViewRewires ?? []).map((rewire) => rewire.fromInput),
        ...(p.dropInputViews ?? []),
      ]) {
        delete next[input];
      }
      for (const entry of moved) {
        if (entry.view !== undefined) next[entry.input] = entry.view;
      }
      if (Object.keys(next).length > 0)
        tx.set(["view", "graphs", graphId, "nodes", p.nodeId, "views"], next);
      else tx.remove(["view", "graphs", graphId, "nodes", p.nodeId, "views"]);
    }

    if (internalLinks.length > 0) {
      const allocator = graphAllocator(tx, graphId, def);
      for (const internal of internalLinks) {
        const id = allocator.mint("l");
        tx.set(["graphs", graphId, "links", id], {
          id,
          from: internal.from,
          to: internal.to,
        });
      }
      allocator.commit();
    }

    for (const r of p.viewRewires ?? []) {
      const representation =
        tx.current.view.graphs[graphId]?.nodes[p.nodeId]?.views?.[r.from];
      if (representation === undefined) continue;
      const targetNode: string = r.node ?? p.nodeId;
      const targetViews =
        tx.current.view.graphs[graphId]?.nodes[targetNode]?.views ?? {};
      tx.set(["view", "graphs", graphId, "nodes", targetNode, "views"], {
        ...targetViews,
        [r.to]: representation,
      });
      if (targetNode !== p.nodeId || r.to !== r.from)
        tx.remove([
          "view",
          "graphs",
          graphId,
          "nodes",
          p.nodeId,
          "views",
          r.from,
        ]);
    }

    // -- Boundary bindings ------------------------------------------------------
    // Whole-boundary replacement per side (like net sinks): the transaction
    // records the old boundary, so undo restores every binding at once.
    for (const side of ["input", "output"] as const) {
      const rewires = boundaryRewires.filter((r) => r.side === side);
      if (rewires.length === 0) continue;
      const key = side === "input" ? "inputs" : "outputs";
      const items =
        (side === "input"
          ? boundaryItems(def.boundary, "inputs")
          : boundaryItems(def.boundary, "outputs")) ?? [];
      const next = items.map((item) => {
        const mine = rewires.filter((r) => r.item === item.id);
        if (mine.length === 0) return item;
        let binds = item.binds;
        const alsoBinds =
          item.alsoBinds !== undefined ? [...item.alsoBinds] : undefined;
        for (const r of mine) {
          if (
            r.alsoIndex === undefined &&
            isNodeBoundaryBinding(binds) &&
            binds.kind !== "widgetTap"
          ) {
            binds = {
              ...binds,
              node: asNodeId(r.node ?? nodeId),
              port: asPortId(r.port),
            };
          } else if (
            r.alsoIndex !== undefined &&
            alsoBinds?.[r.alsoIndex] !== undefined
          ) {
            const current = alsoBinds[r.alsoIndex]!;
            if (
              isNodeBoundaryBinding(current) &&
              current.kind !== "widgetTap"
            ) {
              alsoBinds[r.alsoIndex] = {
                ...current,
                node: asNodeId(r.node ?? nodeId),
                port: asPortId(r.port),
              };
            }
          }
        }
        return {
          ...item,
          binds,
          ...(alsoBinds !== undefined ? { alsoBinds } : {}),
        };
      });
      tx.set(
        ["graphs", graphId, "boundary"],
        withBoundaryItems(
          tx.current.graphs[graphId]!.boundary,
          key,
          next,
        ) as unknown as Json,
      );
    }

    return [];
  },
};

export const REPLACE_COMMANDS: readonly CommandDefinition[] = [nodeReplace];
