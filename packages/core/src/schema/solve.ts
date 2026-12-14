/**
 * Type constraint solving is stage 2 of the derived-state pipeline.
 *
 * Solves MatchType variables over one graph definition's ELABORATED
 * topology. Strictly advisory and strictly downstream: results color pins
 * and noodles, badge conflicts, and refine drop-target highlighting - they
 * are never written back into the document or authored schema, and never
 * feed the same graph's elaboration (document -> elaboration -> solving
 * -> rendering). Boundary derivation may project a child definition's solved
 * outputs into its parent's schema. Conflicting links are marked, not
 * auto-disconnected: a stale document must stay loadable and fixable.
 *
 * Semantics (matching backend V3 validation):
 * - '*' (wildcard) imposes NO constraint. It is not a type variable; it
 *   never captures and never propagates ("no permanent wildcard capture").
 * - Concrete/union types check per edge by atom-set overlap. A union
 *   producer ('IMAGE,LATENT') can feed an IMAGE consumer and a LATENT
 *   consumer simultaneously - unions are never collapsed by solving.
 * - MatchType templates are variables freshened PER NODE OCCURRENCE:
 *   variable identity is (nodeId, templateId). Two instances of one
 *   (subgraph) schema resolve independently. derive-boundary namespaces
 *   inner templates per inner node ('n0:T'); prefixing the instance node id
 *   here compounds to per-occurrence freshness through nesting.
 * - A variable's domain starts at its declared allowedTypes (unrestricted
 *   when absent) and is intersected by every atom-typed edge or authoritative
 *   DynamicSlot selection; var-var edges merge variables (union-find) and
 *   intersect domains. Equality among ports sharing a templateId within one
 *   node is free: same variable.
 * - Resolution: 'resolved' (constrained to one atom), 'ambiguous'
 *   (constrained, several atoms remain - render as the union),
 *   'conflict' (empty domain - every contributing edge is marked and one
 *   diagnostic anchors to a contributing link), or 'unconstrained' (no
 *   concrete constraint touches it - render the declared expression).
 *   Conflict blame is the full contributing edge set, deterministically -
 *   never "whichever link happened to come last".
 *
 * Edges are the type-carrying adjacencies of the definition:
 * - links whose `to` is a node input, with `from` traced upstream through
 *   reroute chains to the real producer (structural feeds into reroutes
 *   carry no constraint themselves; undriven/cyclic chains constrain
 *   nothing);
 * - widget output taps use the widget input's declared type when its value is
 *   local, or trace through that input when another producer drives it;
 * - a selector OUTPUT expands to EVERY candidate branch's producer (policy
 *   can change at any time, so all branches must stay compatible); an
 *   unconsumed selector constrains nothing - it is a type-agnostic
 *   passthrough like a reroute, never a unifier of its own branches;
 * - named-net (source, sink) pairs;
 * - value-source feeds carry values, not types: no constraint.
 *
 * Complexity: O(nodes + elaborated ports + edges * alpha) per definition -
 * one elaboration pass per node, one union-find over edges.
 */

import { diag, type Diagnostic } from "../diagnostics.js";
import {
  messageName,
  messageParts,
  messagePlainText,
  names,
  type MessageName,
  type MessageParts,
} from "../message-names.js";
import {
  boundaryItems,
  type GraphDef,
  type LinkData,
  type NodeData,
} from "../format/document.js";
import {
  asPortId,
  isPortEndpoint,
  portRefKey,
  type LinkId,
  type NodeId,
  type PortRef,
} from "../ids.js";
import { subgraphDefIdOf } from "../invariants.js";
import { primitiveOf } from "../primitive.js";
import { noteWork, uncounted } from "../work-counts.js";
import { activeLocale } from "../i18n/index.js";
import { buildRerouteIndex, traceEndpointAll } from "../reroute.js";
import { wireGroupsOf } from "../wire-groups.js";
import {
  Formula,
  FormulaRefused,
  UNKNOWN,
  type FormulaValue,
} from "../mirror/formula.js";
import {
  admittedInputType,
  assetCoercible,
  atomNamesOf,
  catalogAdmittedTypeIds,
  catalogTypesCompatible,
  coercionTargetsOf,
  containsRecord,
  recordConnectionProblem,
  typesCompatible,
} from "./type-relations.js";
import type { SchemaResolver } from "./derive-boundary.js";
import {
  typeHasProblemWords,
  typeProblemWords,
  typeListOwners,
  type TypeDisplayNames,
} from "./type-presentation.js";
import {
  buildGraphConnectivity,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  EMPTY_CONNECTIVITY,
  type Connectivity,
  type ElaborateOptions,
  type ElaboratedInput,
  type ElaboratedInterface,
  type ElaboratedOutput,
  type FormulaContext,
} from "./elaborate.js";
import { effectiveWidgetDefault } from "./widget-defaults.js";
import {
  canonicalTypeIdOf,
  cardinalityOf,
  effectiveAbsentPolicy,
  inputsOf,
  outputsOf,
  parseAssetTypeId,
  parseListTypeId,
  parseStreamTypeId,
  scopeRowsOf,
  typeExprFromTypeId,
  type InputSpec,
  type NodeSchema,
  type NodeSelectorSpec,
  type TypeExpr,
} from "./model.js";
import { fileTapOutput } from "./type-relations.js";

export { typeProblemWords } from "./type-presentation.js";

/** Every variable occurring in `t`, including inside list/asset elements. */
function* nestedVariablesOf(
  t: TypeExpr,
): Generator<TypeExpr & { kind: "variable" }> {
  if (t.kind === "variable") yield t;
  else if (t.kind === "record" && t.templateId !== undefined)
    yield { kind: "variable", templateId: t.templateId };
  else if (t.kind === "tuple")
    for (const element of t.elements) yield* nestedVariablesOf(element);
  else if (t.kind === "tuple_element" && t.element !== undefined)
    yield* nestedVariablesOf(t.element);
  else if (t.kind === "list" || t.kind === "asset" || t.kind === "stream")
    yield* nestedVariablesOf(t.element);
}

const substituteTypeBindings = (
  type: TypeExpr,
  bindings: ReadonlyMap<string, TypeExpr>,
): TypeExpr => {
  if (type.kind === "variable") return bindings.get(type.templateId) ?? type;
  if (type.kind === "tuple")
    return {
      ...type,
      elements: type.elements.map((element) =>
        substituteTypeBindings(element, bindings),
      ),
    };
  if (type.kind === "tuple_element")
    return type.element === undefined
      ? type
      : { ...type, element: substituteTypeBindings(type.element, bindings) };
  if (type.kind !== "list" && type.kind !== "asset" && type.kind !== "stream")
    return type;
  const element = substituteTypeBindings(type.element, bindings);
  return element === type.element ? type : { kind: type.kind, element };
};

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type VarResolution =
  /** No concrete constraint binds it; render the declared expression. */
  | { readonly kind: "unconstrained" }
  | { readonly kind: "resolved"; readonly name: string }
  /** Valid but not pinned to one atom; render as the union of `names`. */
  | { readonly kind: "ambiguous"; readonly names: readonly string[] }
  | { readonly kind: "conflict" };

/**
 * Per-edge verdict. 'unknown' means the solver could not type an endpoint
 * (unresolvable schema, port not currently elaborated) - structurally the
 * validator's business, not a type mismatch.
 */
export type EdgeVerdict = "ok" | "mismatch" | "unknown";

/** Key for a named-net sink's verdict: the net id plus sink ordinal. */
export const netSinkKey = (netId: string, sinkIndex: number): string =>
  `${netId}[${sinkIndex}]`;

/** A workflow fact or an estimate; repeated runs never make an estimate exact. */
export type ListCountFact =
  | { readonly kind: "known"; readonly count: number }
  | {
      readonly kind: "estimate";
      readonly count: number;
      readonly sources: readonly ("asset" | "last-run")[];
    };

/** Conflicting estimates stay unknown; workflow facts take precedence. */
export function combineListCountFacts(
  facts: readonly (ListCountFact | undefined)[],
): ListCountFact | undefined {
  if (facts.length === 0 || facts.some((fact) => fact === undefined))
    return undefined;
  const present = facts as readonly ListCountFact[];
  const known = present.filter((fact) => fact.kind === "known");
  const candidates = known.length > 0 ? known : present;
  const first = candidates[0]!;
  if (!candidates.every((fact) => fact.count === first.count)) return undefined;
  return known.length > 0
    ? first
    : {
        kind: "estimate",
        count: first.count,
        sources: [
          ...new Set(
            present.flatMap((fact) =>
              fact.kind === "estimate" ? fact.sources : [],
            ),
          ),
        ],
      };
}

export interface SolveResult {
  /** Resolution of variable `templateId` as it occurs on node `node`. */
  resolutionOf(node: NodeId, templateId: string): VarResolution;
  /** Type after replacing this input's driver, while keeping its socket occupied. */
  replacementInputTypeOf(
    node: NodeId,
    port: string,
    removeProjectedBinding?: boolean,
  ): TypeExpr | undefined;
  /**
   * Display type of an elaborated port with solved variables substituted
   * (resolved -> concrete, ambiguous -> union, otherwise the declared
   * expression). Undefined when the node/port is not elaborated.
   */
  portTypeOf(
    node: NodeId,
    side: "input" | "output",
    port: string,
    namespaceVariables?: boolean,
  ): TypeExpr | undefined;
  /** Outer shape delivered by wires, before any consumer-side list adaptation. */
  incomingCardinalityOf(
    node: NodeId,
    port: string,
  ): "list" | "scalar" | "unknown";
  /** A retained wire does not drive an input set up for another declared kind. */
  inputIsInactive(node: NodeId, port: string): boolean;
  /** Exact contribution to a joined list: one scalar or a list's length; absent means unknown. */
  itemCountOf(
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): number | undefined;
  /** Exact list length, separate from type; undefined means unknown or not a list. */
  listCountOf(
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): number | undefined;
  /** List length and provenance; estimates never become exact item counts. */
  listCountFactOf(
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): ListCountFact | undefined;
  /** Selected files read by this count, including facts that are not available yet. */
  listCountFilesOf(
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): readonly string[];
  /** Current estimates read by this count, even when they disagree. */
  listCountEstimateReadOf(
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): boolean;
  /** Type delivered by a projected input after this graph's constraints. */
  projectedInputTypeOf(index: number): TypeExpr | undefined;
  /** Domain shared by the undriven branches of a boundary input. */
  fanTypeOf(item: string, namespaceVariables: boolean): TypeExpr | undefined;
  /** Verdicts for consumer-delivering links (structural feeds absent). */
  readonly linkVerdicts: ReadonlyMap<LinkId, EdgeVerdict>;
  /** Verdicts per named-net sink, keyed by netSinkKey(). */
  readonly netSinkVerdicts: ReadonlyMap<string, EdgeVerdict>;
  readonly diagnostics: readonly Diagnostic[];
}

// ---------------------------------------------------------------------------
// Variable store (union-find with domain intersection)
// ---------------------------------------------------------------------------

type EdgeSource =
  | { readonly kind: "link"; readonly id: LinkId }
  | { readonly kind: "net"; readonly id: string; readonly sinkIndex: number }
  | {
      readonly kind: "projectedInput";
      readonly index: number;
      readonly to: PortRef;
      readonly label?: string;
    };
type SlotBindingSource = { readonly ref: PortRef; readonly variant: string };

type VarKey = string | symbol;
type VarOwner =
  | {
      readonly kind: "node";
      readonly node: NodeId;
      readonly templateId: string;
    }
  | {
      readonly kind: "projected";
      readonly to: PortRef;
      readonly templateId: string;
    };

interface VarRecord {
  parent: VarKey;
  readonly owner: VarOwner;
  rank: number;
  /** Remaining atom candidates; undefined = unrestricted. */
  domain?: ReadonlySet<string>;
  /** True once an edge or persisted DynamicSlot selection constrained this class. */
  constrained: boolean;
  /** Contributing edges, for deterministic conflict blame. */
  sources: EdgeSource[];
  /** Authoritative stored slot choices constraining this class. */
  slotBindings: SlotBindingSource[];
  /** Record-bearing producer declarations cannot be rebuilt from runtime IDs. */
  recordTypes: Map<string, TypeExpr>;
}

const varKeyOf = (node: NodeId, templateId: string): string =>
  `${node.length}:${node}${templateId}`;

class VarStore {
  private readonly vars = new Map<VarKey, VarRecord>();

  ensure(
    key: VarKey,
    declared: TypeExpr & { kind: "variable" },
    owner: VarOwner,
  ): void {
    const existing = this.vars.get(key);
    const declaredAtoms = atomNamesOf(declared);
    if (!existing) {
      this.vars.set(key, {
        parent: key,
        owner,
        rank: 0,
        ...(declaredAtoms !== undefined
          ? { domain: new Set(declaredAtoms) }
          : {}),
        constrained: false,
        sources: [],
        slotBindings: [],
        recordTypes: new Map(),
      });
      return;
    }
    // Multiple declarations of one template on one node must agree; if a
    // schema declares differing allowed sets, the variable honors all of
    // them (intersection) - declaration alone never marks it constrained.
    if (declaredAtoms !== undefined) {
      const root = this.find(key);
      root.domain = intersect(root.domain, declaredAtoms);
    }
  }

  find(key: VarKey): VarRecord {
    let rec = this.vars.get(key);
    if (!rec) throw new Error(`unregistered type variable '${String(key)}'`);
    // Path halving.
    while (rec.parent !== key) {
      const parent: VarRecord = this.vars.get(rec.parent)!;
      rec.parent = parent.parent;
      key = rec.parent;
      rec = this.vars.get(key)!;
    }
    return rec;
  }

  constrain(
    key: VarKey,
    atoms: readonly string[],
    source?: EdgeSource,
    producer?: TypeExpr,
  ): void {
    const root = this.find(key);
    root.domain = intersect(root.domain, atoms);
    root.constrained = true;
    if (source !== undefined) root.sources.push(source);
    const id = producer === undefined ? undefined : canonicalTypeIdOf(producer);
    if (id !== undefined && containsRecord(producer!) && atoms.includes(id))
      root.recordTypes.set(id, producer!);
  }

  bind(key: VarKey, atom: string, source: SlotBindingSource): void {
    const root = this.find(key);
    root.domain = intersect(root.domain, [atom]);
    root.constrained = true;
    root.slotBindings.push(source);
  }

  merge(a: VarKey, b: VarKey, source: EdgeSource): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) {
      ra.sources.push(source);
      return;
    }
    const [winner, loser] = ra.rank >= rb.rank ? [ra, rb] : [rb, ra];
    if (winner.rank === loser.rank) winner.rank++;
    loser.parent = winner.parent;
    if (loser.domain !== undefined)
      winner.domain = intersect(winner.domain, [...loser.domain]);
    winner.constrained = winner.constrained || loser.constrained;
    winner.sources.push(...loser.sources, source);
    winner.slotBindings.push(...loser.slotBindings);
    for (const [name, type] of loser.recordTypes)
      winner.recordTypes.set(name, type);
  }

  roots(): IterableIterator<VarRecord> {
    const seen = new Set<VarRecord>();
    for (const key of this.vars.keys()) seen.add(this.find(key));
    return seen.values();
  }

  resolutionOf(key: VarKey): VarResolution {
    if (!this.vars.has(key)) return { kind: "unconstrained" };
    return resolutionOfRoot(this.find(key));
  }
}

const intersect = (
  domain: ReadonlySet<string> | undefined,
  atoms: readonly string[],
): ReadonlySet<string> => {
  if (domain === undefined) return new Set(atoms);
  return new Set(atoms.filter((a) => domain.has(a)));
};

const resolutionOfRoot = (root: VarRecord): VarResolution => {
  if (root.domain !== undefined && root.domain.size === 0)
    return { kind: "conflict" };
  if (!root.constrained) return { kind: "unconstrained" };
  const names = [...(root.domain ?? [])];
  if (names.length === 1) return { kind: "resolved", name: names[0]! };
  if (names.length > 1) return { kind: "ambiguous", names };
  // A constrained class without a finite domain cannot resolve to an atom.
  return { kind: "unconstrained" };
};

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

export interface SolveOptions extends ElaborateOptions {
  /** Observe node, elaborated-port and type-pair visits without timing the host. */
  readonly onWork?: (kind: "node" | "port" | "constraint") => void;
  /** Resolve a concrete node when its schema depends on occurrence-local data. */
  readonly resolveNode?: (node: NodeData) => NodeSchema | undefined;
  /** Optional occurrence-aware connectivity used by scene projections. */
  readonly connectivityOf?: (nodeId: NodeId) => Connectivity;
  /** Resolve a list output whose producer lives inside a concrete subgraph occurrence. */
  readonly outputListCountOf?: (
    node: NodeId,
    port: string,
  ) => number | undefined;
  /** Held metadata for a list output, never a workflow fact. */
  readonly outputListCountEstimateOf?: (
    node: NodeId,
    port: string,
  ) => Extract<ListCountFact, { kind: "estimate" }> | undefined;
  readonly outputListCountFilesOf?: (
    node: NodeId,
    port: string,
  ) => readonly string[];
  readonly outputListCountEstimateReadOf?: (
    node: NodeId,
    port: string,
  ) => boolean;
  /** Leave a matched slot's choice to its caller, retaining all other constraints. */
  readonly unboundSlot?: (node: NodeId, port: string) => boolean;
  /** A solved wall pin constrains its inner match variables without supplying a value. */
  readonly boundaryTypes?: readonly {
    readonly node: NodeId;
    readonly port: string;
    readonly side: "input" | "output";
    readonly type: TypeExpr;
  }[];
  /** Producer types projected through a parent occurrence input. */
  readonly projectedInputs?: readonly {
    readonly type: TypeExpr;
    readonly to: PortRef;
    /** Exact count from this occurrence's producer; absent means unknown. */
    readonly itemCount?: number;
    readonly itemCountEstimate?: Extract<ListCountFact, { kind: "estimate" }>;
    readonly countFiles?: readonly string[];
    readonly countEstimateRead?: boolean;
    readonly label?: string;
    /** Shared identity for multiple edges from one projected producer node. */
    readonly variableSource?: symbol;
  }[];
  /**
   * Port tables kept from the last solve of this graph. The caller answers
   * `touched` for every node whose `connectivityOf` answers may differ from
   * that solve's, and hands `out`'s keep to the next solve.
   */
  readonly kept?: {
    readonly prior: SolveKeep | undefined;
    readonly touched: (node: NodeId) => boolean;
    readonly touchedNodes?: {
      readonly all: boolean;
      readonly nodes: ReadonlySet<string>;
    };
    readonly standardResolveNode?: boolean;
    readonly graphsStand?: boolean;
    readonly out: (keep: SolveKeep) => void;
  };
}

/** The solve now running. A kept node's interface asks it, never the solve that first built the node. */
interface SolveLive {
  options: SolveOptions;
  connectivityOf: (nodeId: NodeId) => Connectivity;
  resolve: SchemaResolver;
  readonly askedNodes: Set<NodeId>;
  readonly askedParts: Set<NodeId>;
}

interface KeptSolvePartPlan {
  readonly first: NodeId;
  readonly group: number | undefined;
  readonly nodeIds: readonly NodeId[];
}

/** What is kept of one group of wired nodes: its nodes as prepared, and its solve. */
interface KeptPartSolve {
  readonly entries: readonly PreparedNode[];
  /** Set when the solve asked a provider outside the graph, then or later. Such a group is solved again every time. */
  readonly mark: { asked: boolean };
  /** The declarations the solve asked the catalog for, by type. */
  readonly resolved: ReadonlyMap<string, NodeSchema | undefined>;
  readonly result: SolveResult;
}

/** One answer a provider outside the node gave while its interface was worked out. */
interface PreparedProviderRead {
  readonly key: string;
  readonly args: readonly unknown[];
  readonly answer: unknown;
}

/** One node's port tables, read from its worked-out interface. */
interface PreparedNode {
  readonly node: NodeData;
  readonly schema: NodeSchema;
  /** Provider answers read outside the node, or `asked` when a late formula read ran after preparation. */
  readonly mark: { asked: boolean; readonly reads: PreparedProviderRead[] };
  readonly elaborated: ElaboratedInterface;
  readonly inputs: ReadonlyMap<string, TypeExpr>;
  readonly outputs: ReadonlyMap<string, TypeExpr>;
  readonly slots: readonly ElaboratedInput[];
  readonly inputLabels: Map<string, string>;
  readonly outputLabels: Map<string, string> | undefined;
  readonly fileRows: Map<string, InputSpec> | undefined;
  readonly wholeListInputs: Map<string, true | string> | undefined;
  readonly failInputs: Set<string> | undefined;
  readonly knownOutputs: Set<string> | undefined;
  readonly optionalOutputs: Set<string> | undefined;
  readonly inactiveOutputs: readonly string[];
  readonly countInputs: ReadonlyMap<string, ElaboratedInput>;
  readonly countOutputs: ReadonlyMap<string, ElaboratedOutput>;
}

/** What one solve of a graph remembers so the next can keep the port tables of nodes an edit cannot have changed. */
export interface SolveKeep {
  readonly live: SolveLive;
  readonly locale: string;
  /** Every option that is not a provider, by name. A kept table stands only while these are the same objects. */
  readonly plain: ReadonlyMap<string, unknown>;
  readonly nodes: ReadonlyMap<NodeId, PreparedNode>;
  readonly displayNames: SchemaResolver["typeDisplayNames"];
  readonly acceptance: unknown;
  /** The solve of each group of wired nodes, by the group's first node. */
  readonly parts?: ReadonlyMap<NodeId, KeptPartSolve>;
  /** The nodes of every group this solve solved again. */
  readonly solvedAgain?: ReadonlySet<NodeId>;
  readonly defNodes?: GraphDef["nodes"];
  readonly nodeIds?: readonly NodeId[];
  readonly entries?: readonly PreparedNode[];
  readonly entryIndexById?: ReadonlyMap<NodeId, number>;
  readonly catalogSchemas?: ReadonlyMap<string, NodeSchema | undefined>;
  readonly providerNodes?: ReadonlySet<NodeId>;
  readonly derivedNodes?: ReadonlySet<NodeId>;
  readonly wires?: GraphWires;
  readonly partPlans?: readonly KeptSolvePartPlan[];
  readonly partFirstOfGroup?: ReadonlyMap<number, NodeId>;
  readonly partResolvedSchemas?: ReadonlyMap<string, NodeSchema | undefined>;
}

/**
 * The nodes whose wiring may differ between two versions of a graph: both
 * ends of every wire that was added, removed or replaced. `all` when a
 * changed wire runs through a reroute point, or the nets, boundary or
 * reroute points are not the same objects.
 */
export function wireTouchedNodes(
  before: GraphWires,
  after: GraphWires,
): WireTouched {
  if (
    before.nets !== after.nets ||
    before.boundary !== after.boundary ||
    before.reroutes !== after.reroutes
  )
    return { all: true, nodes: new Set() };
  if (before.links === after.links) return { all: false, nodes: new Set() };
  // The picture, both solvers and the problem scan ask about the same two versions after one edit.
  let known = wireChanges.get(before.links);
  if (known === undefined)
    wireChanges.set(before.links, (known = new WeakMap()));
  let found = known.get(after.links);
  if (found === undefined)
    known.set(
      after.links,
      (found = changedWireEnds(before.links, after.links)),
    );
  return found;
}

/** The parts of a graph that say what is wired to what. A keep holds these, not the graph, so a graph given a new member is seen to have changed. */
export interface GraphWires {
  readonly links: GraphDef["links"];
  readonly nets: GraphDef["nets"];
  readonly boundary?: GraphDef["boundary"] | undefined;
  readonly reroutes: GraphDef["reroutes"];
}
export const graphWiresOf = (def: GraphDef): GraphWires => ({
  links: def.links,
  nets: def.nets,
  boundary: def.boundary,
  reroutes: def.reroutes,
});
type WireTouched = {
  readonly all: boolean;
  readonly nodes: ReadonlySet<string>;
};
const wireChanges = new WeakMap<
  GraphDef["links"],
  WeakMap<GraphDef["links"], WireTouched>
>();

function changedWireEnds(
  before: GraphDef["links"],
  after: GraphDef["links"],
): WireTouched {
  noteWork("wiringIndexes");
  const nodes = new Set<string>();
  let all = false;
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = before[id];
    const is = after[id];
    if (was === is) continue;
    for (const link of [was, is])
      for (const end of link === undefined ? [] : [link.from, link.to]) {
        if ("node" in end) nodes.add(end.node);
        else all = true;
      }
  }
  return { all, nodes };
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparingPrepared =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;
// These options steer the solve itself and never reach a node's interface.
const SOLVE_ONLY_OPTIONS = new Set([
  "kept",
  "projectedInputs",
  "boundaryTypes",
]);

const plainOptionsOf = (options: SolveOptions): Map<string, unknown> =>
  new Map(
    Object.entries(options)
      .filter(([key, value]) => !SOLVE_ONLY_OPTIONS.has(key))
      .map(([key, value]) => [
        key,
        typeof value === "function" ? "provider" : value,
      ]),
  );

/** The options as a node's interface gets them: each provider asks the solve then running and records the answer read during preparation. */
function optionsThrough(
  live: SolveLive,
  nodeId: NodeId,
  mark: { asked: boolean; reads: PreparedProviderRead[]; preparing: boolean },
): SolveOptions {
  const through: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(live.options)) {
    if (SOLVE_ONLY_OPTIONS.has(key)) continue;
    through[key] =
      typeof value !== "function"
        ? value
        : (...args: unknown[]): unknown => {
            const answer = (
              live.options as unknown as Record<
                string,
                ((...all: unknown[]) => unknown) | undefined
              >
            )[key]?.(...args);
            if (
              key !== "connectivityOf" &&
              key !== "resolveNode" &&
              key !== "onWork"
            ) {
              if (mark.preparing) {
                if (
                  !mark.reads.some(
                    (read) =>
                      read.key === key &&
                      read.args.length === args.length &&
                      read.args.every((arg, index) =>
                        Object.is(arg, args[index]),
                      ),
                  )
                ) {
                  mark.reads.push({ key, args, answer });
                }
              } else {
                mark.asked = true;
                live.askedNodes.add(nodeId);
              }
            }
            return answer;
          };
  }
  return through as SolveOptions;
}

/** A node's wiring as the solve then running has it. */
function connectivityThrough(live: SolveLive, nodeId: NodeId): Connectivity {
  // Asked each time and never held: an answer belongs to the solve that gave it, and holding one would hold that solve.
  const now = (): Connectivity => live.connectivityOf(nodeId);
  const shape = now();
  return {
    isInputConnected: (port) => now().isInputConnected(port),
    isOutputConnected: (port, kind) => now().isOutputConnected(port, kind),
    ...(shape.isWidgetTapConnected === undefined
      ? {}
      : {
          isWidgetTapConnected: (port: string) =>
            now().isWidgetTapConnected?.(port) ?? false,
        }),
    ...(shape.isInputBound === undefined
      ? {}
      : {
          isInputBound: (port: string) => now().isInputBound?.(port) ?? false,
        }),
    ...(shape.inputPorts === undefined
      ? {}
      : { inputPorts: () => now().inputPorts?.() ?? [] }),
    ...(shape.outputPorts === undefined
      ? {}
      : { outputPorts: () => now().outputPorts?.() ?? [] }),
  };
}

function prepareNode(
  schema: NodeSchema,
  node: NodeData,
  connectivity: Connectivity,
  options: SolveOptions,
  mark: { asked: boolean; readonly reads: PreparedProviderRead[] },
  onWork: SolveOptions["onWork"],
): PreparedNode {
  const e = elaborateInterface(schema, node, connectivity, options);
  const inputs = new Map<string, TypeExpr>();
  const outputs = new Map<string, TypeExpr>();
  const slots: ElaboratedInput[] = [];
  const inputLabels = new Map<string, string>();
  let outputLabels: Map<string, string> | undefined;
  let fileRows: Map<string, InputSpec> | undefined;
  let wholeListInputs: Map<string, true | string> | undefined;
  let failInputs: Set<string> | undefined;
  let knownOutputs: Set<string> | undefined;
  let optionalOutputs: Set<string> | undefined;
  const inactiveOutputs: string[] = [];
  for (const item of elabInputsOf(e)) {
    onWork?.("port");
    const key = item.address.port;
    inputs.set(key, item.spec.type);
    if (item.spec.fileReader !== undefined)
      (fileRows ??= new Map()).set(key, item.spec);
    inputLabels.set(key, item.spec.displayName ?? item.spec.id);
    if (item.spec.acceptsList)
      (wholeListInputs ??= new Map()).set(key, item.spec.acceptsList);
    if (item.origin.kind === "slot" || item.spec.sharedKind !== undefined)
      slots.push(item);
    if (effectiveAbsentPolicy(item.spec) === "fail")
      (failInputs ??= new Set()).add(key);
  }
  for (const item of elabOutputsOf(e)) {
    onWork?.("port");
    const key = item.address.port;
    outputs.set(key, item.spec.type);
    if (item.kept !== undefined)
      inactiveOutputs.push(JSON.stringify([node.id, key]));
    (outputLabels ??= new Map()).set(
      key,
      item.spec.displayName ?? item.spec.id,
    );
    if (item.spec.knownValue !== undefined)
      (knownOutputs ??= new Set()).add(key);
    if (item.spec.optional) (optionalOutputs ??= new Set()).add(key);
  }
  return {
    node,
    schema,
    mark,
    elaborated: e,
    inputs,
    outputs,
    slots,
    inputLabels,
    outputLabels,
    fileRows,
    wholeListInputs,
    failInputs,
    knownOutputs,
    optionalOutputs,
    inactiveOutputs,
    countInputs: new Map(
      [...elabInputsOf(e)]
        .filter((item) => item.apiName !== undefined && item.kept === undefined)
        .map((item) => [item.address.port, item]),
    ),
    countOutputs: new Map(
      [...elabOutputsOf(e)]
        .filter((item) => item.wireable !== false && item.kept === undefined)
        .map((item) => [item.address.port, item]),
    ),
  };
}

/** The members of a prepared node a kept copy must match, as plain text. */
const preparedText = (entry: PreparedNode): string =>
  JSON.stringify([
    [...entry.inputs],
    [...entry.outputs],
    entry.slots.map((item) => item.address.port),
    [...entry.inputLabels],
    [...(entry.outputLabels ?? [])],
    [...(entry.fileRows?.keys() ?? [])],
    [...(entry.wholeListInputs ?? [])],
    [...(entry.failInputs ?? [])],
    [...(entry.knownOutputs ?? [])],
    [...(entry.optionalOutputs ?? [])],
    entry.inactiveOutputs,
    [...entry.countInputs.keys()],
    [...entry.countOutputs.keys()],
    Object.keys(entry.elaborated.countPathConditions ?? {}),
  ]);

interface PortTypes {
  readonly inputs: ReadonlyMap<string, TypeExpr>;
  readonly outputs: ReadonlyMap<string, TypeExpr>;
}

/**
 * Solve one graph definition's types. Pure and deterministic; elaboration
 * diagnostics produced internally are NOT re-reported (callers elaborate for
 * rendering anyway) - only solver diagnostics come back.
 *
 * A graph without a boundary and without anything projected into it is
 * solved one group of wired nodes at a time, since a type passes only along
 * a wire. With `kept`, a group none of whose nodes or wires changed keeps
 * its solve.
 */
/**
 * Solve one node's output types directly from its already-elaborated inputs and outputs
 * without building and elaborating a synthetic declaration.
 */
export function solveElaboratedNodeTypes(
  parentGraph: GraphDef,
  node: NodeData,
  baseSchema: NodeSchema,
  elaboratedInputs: readonly ElaboratedInput[],
  elaboratedOutputs: readonly ElaboratedOutput[],
  projectedInputs: NonNullable<SolveOptions["projectedInputs"]>,
  typeAcceptance?: SchemaResolver["typeAcceptance"],
): SolveResult {
  const inputs = new Map<string, TypeExpr>();
  const outputs = new Map<string, TypeExpr>();
  const inputLabels = new Map<string, string>();
  let outputLabels: Map<string, string> | undefined;
  let wholeListInputs: Map<string, true | string> | undefined;
  let failInputs: Set<string> | undefined;
  elaboratedInputs.forEach((input, i) => {
    const key = `input_${i}`;
    inputs.set(key, input.spec.type);
    inputLabels.set(key, key);
    if (input.spec.acceptsList)
      (wholeListInputs ??= new Map()).set(key, input.spec.acceptsList);
    if (!input.spec.optional) (failInputs ??= new Set()).add(key);
  });
  elaboratedOutputs.forEach((item, i) => {
    const key = `output_${i}`;
    outputs.set(key, item.spec.type);
    (outputLabels ??= new Map()).set(key, key);
  });
  const syntheticInputs = elaboratedInputs.map((input, i) => ({
    ...input,
    address: { ...input.address, port: `input_${i}` },
    apiName: `input_${i}`,
  }));
  const emptyElaborated = {
    items: syntheticInputs,
    inputs: syntheticInputs,
    outputs: [],
    widgets: [],
    submissionValues: [],
    constructs: [],
    groups: [],
    diagnostics: [],
  } as unknown as ElaboratedInterface;
  const entry: PreparedNode = {
    node,
    schema: baseSchema,
    mark: { asked: false, reads: [] },
    elaborated: emptyElaborated,
    inputs,
    outputs,
    slots: [],
    inputLabels,
    outputLabels,
    fileRows: undefined,
    wholeListInputs,
    failInputs,
    knownOutputs: undefined,
    optionalOutputs: undefined,
    inactiveOutputs: [],
    countInputs: new Map(),
    countOutputs: new Map(),
  };
  const graph: GraphDef = {
    ...parentGraph,
    nodes: { [node.id]: node },
    links: {},
    nets: {},
    reroutes: {},
  };
  const nativeResolve: SchemaResolver = Object.assign(
    () => baseSchema,
    typeAcceptance === undefined ? {} : { typeAcceptance },
  );
  const options: SolveOptions = { projectedInputs };
  noteWork("typeSolves");
  return solvePreparedGraphTypes(
    graph,
    nativeResolve,
    options,
    tablesOf([entry], () => EMPTY_CONNECTIVITY, options),
  );
}

export function solveGraphTypes(
  def: GraphDef,
  resolve: SchemaResolver,
  options: SolveOptions = {},
): SolveResult {
  const keeping = options.kept;
  // The result and the interfaces it holds keep their options. Those must not
  // reach the last solve's keep, or each solve would hold the one before it.
  const lasting =
    keeping === undefined
      ? options
      : (Object.fromEntries(
          Object.entries(options).filter(([key]) => key !== "kept"),
        ) as SolveOptions);
  const prepared = prepareNodes(def, resolve, lasting, keeping);
  const { live, prior, connectivityOf } = prepared;
  const displayNames = resolve.typeDisplayNames;
  const acceptance = resolve.typeAcceptance?.();
  const wires = graphWiresOf(def);
  const keep = (
    parts?: ReadonlyMap<NodeId, KeptPartSolve>,
    solvedAgain?: ReadonlySet<NodeId>,
    partPlans?: readonly KeptSolvePartPlan[],
    partFirstOfGroup?: ReadonlyMap<number, NodeId>,
    partResolvedSchemas?: ReadonlyMap<string, NodeSchema | undefined>,
  ): void => {
    keeping?.out({
      live: live!,
      locale: prepared.locale,
      plain: prepared.plain!,
      nodes: prepared.keptNodes!,
      displayNames,
      acceptance,
      defNodes: def.nodes,
      ...(prepared.nodeIds === undefined ? {} : { nodeIds: prepared.nodeIds }),
      ...(prepared.keptNodes === undefined
        ? {}
        : { entries: prepared.entries }),
      ...(prepared.entryIndexById === undefined
        ? {}
        : { entryIndexById: prepared.entryIndexById }),
      ...(prepared.catalogSchemas === undefined
        ? {}
        : { catalogSchemas: prepared.catalogSchemas }),
      ...(prepared.providerNodes === undefined
        ? {}
        : { providerNodes: prepared.providerNodes }),
      ...(prepared.derivedNodes === undefined
        ? {}
        : { derivedNodes: prepared.derivedNodes }),
      wires,
      ...(parts === undefined ? {} : { parts }),
      ...(solvedAgain === undefined ? {} : { solvedAgain }),
      ...(partPlans === undefined ? {} : { partPlans }),
      ...(partFirstOfGroup === undefined ? {} : { partFirstOfGroup }),
      ...(partResolvedSchemas === undefined ? {} : { partResolvedSchemas }),
    });
  };
  if (
    def.boundary !== undefined ||
    (lasting.projectedInputs?.length ?? 0) > 0 ||
    (lasting.boundaryTypes?.length ?? 0) > 0
  ) {
    keep();
    noteWork("typeSolves");
    return solvePreparedGraphTypes(
      def,
      resolve,
      lasting,
      tablesOf(prepared.entries, connectivityOf, lasting),
    );
  }
  // The groups of wired nodes, each with the nodes the graph holds of it, in the order of each group's first node.
  const wired = wireGroupsOf(def);
  const priorParts =
    prior !== undefined &&
    prior.displayNames === displayNames &&
    prior.acceptance === acceptance
      ? prior.parts
      : undefined;
  const sameWires =
    prior?.wires !== undefined &&
    prior.wires.links === def.links &&
    prior.wires.nets === def.nets &&
    prior.wires.reroutes === def.reroutes &&
    prior.wires.boundary === def.boundary;
  const canReusePartPlans =
    live !== undefined &&
    priorParts !== undefined &&
    sameWires &&
    prepared.sameNodeKeys &&
    prior?.partPlans !== undefined &&
    prior.partFirstOfGroup !== undefined &&
    prior.partResolvedSchemas !== undefined &&
    [...prior.partResolvedSchemas].every(
      ([type, schema]) => resolve(type) === schema,
    );

  const byId = <T extends { readonly id: string }>(
    list: readonly T[] | undefined,
  ): Record<string, T> =>
    Object.fromEntries((list ?? []).map((item) => [item.id, item]));

  let keptParts: ReadonlyMap<NodeId, KeptPartSolve> | undefined;
  let solvedAgain: Set<NodeId> | undefined;
  let partPlansOut: readonly KeptSolvePartPlan[] | undefined;
  let partFirstOfGroupOut: ReadonlyMap<number, NodeId> | undefined;
  let partResolvedOut: ReadonlyMap<string, NodeSchema | undefined> | undefined;
  let partResultsInOrder: SolveResult[];
  let resultOfGroup: (group: number) => SolveResult | undefined;
  let resultOfLone: (node: NodeId) => SolveResult | undefined;
  let solved = false;
  let reused = false;
  let partCount = 0;

  if (canReusePartPlans) {
    const plans = prior!.partPlans!;
    const firstOfGroup = prior!.partFirstOfGroup!;
    partCount = plans.length;
    const dirtyNodes = prepared.dirtyPartNodes!;
    if (dirtyNodes.size === 0 && live.askedParts.size === 0) {
      keptParts = priorParts!;
      solvedAgain = new Set<NodeId>();
      reused = plans.length > 0;
      partPlansOut = plans;
      partFirstOfGroupOut = firstOfGroup;
      partResolvedOut = prior!.partResolvedSchemas!;
      partResultsInOrder = plans.map(
        (plan) => keptParts!.get(plan.first)!.result,
      );
    } else {
      const dirtyGroups = new Set<number>();
      const dirtyLones = new Set<NodeId>();
      for (const id of dirtyNodes) {
        const g = wired.groupOf.get(id);
        if (g === undefined) dirtyLones.add(id);
        else dirtyGroups.add(g);
      }
      const nextParts = new Map(priorParts!);
      const nextResolved = new Map(prior!.partResolvedSchemas!);
      solvedAgain = new Set<NodeId>();
      partResultsInOrder = new Array<SolveResult>(plans.length);
      for (let i = 0; i < plans.length; i++) {
        const plan = plans[i]!;
        const isDirty =
          (plan.group === undefined
            ? dirtyLones.has(plan.first)
            : dirtyGroups.has(plan.group)) || live.askedParts.has(plan.first);
        const before = priorParts!.get(plan.first);
        if (!isDirty && before !== undefined && !before.mark.asked) {
          reused = true;
          partResultsInOrder[i] = before.result;
          continue;
        }
        const partNodes: NodeData[] = [];
        const partEntries: PreparedNode[] = [];
        for (const id of plan.nodeIds) {
          const node = def.nodes[id];
          if (node !== undefined) partNodes.push(node);
          const entry = prepared.entryOf.get(id);
          if (entry !== undefined) partEntries.push(entry);
        }
        if (
          !isDirty &&
          before !== undefined &&
          !before.mark.asked &&
          before.entries.length === partEntries.length &&
          before.entries.every((entry, idx) => entry === partEntries[idx])
        ) {
          reused = true;
          partResultsInOrder[i] = before.result;
          continue;
        }
        solved = true;
        for (const node of partNodes) solvedAgain.add(node.id);
        live.askedParts.delete(plan.first);
        const group =
          plan.group === undefined ? undefined : wired.groups[plan.group]!;
        const pDef = {
          ...def,
          nodes: byId(partNodes),
          links: byId(group?.links),
          nets: byId(group?.nets),
          reroutes: byId(group?.reroutes),
        } as GraphDef;
        const kept = solvePartThrough(pDef, partEntries, live, plan.first);
        for (const [type, schema] of kept.resolved)
          nextResolved.set(type, schema);
        nextParts.set(plan.first, kept);
        partResultsInOrder[i] = kept.result;
      }
      keptParts = nextParts;
      partPlansOut = plans;
      partFirstOfGroupOut = firstOfGroup;
      partResolvedOut = nextResolved;
    }
    const finalParts = keptParts;
    resultOfGroup = (group) => {
      const first = firstOfGroup.get(group);
      return first === undefined ? undefined : finalParts.get(first)?.result;
    };
    resultOfLone = (node) => finalParts.get(node)?.result;
  } else {
    const parts: {
      first: NodeId | undefined;
      group: number | undefined;
      nodes: NodeData[];
      nodeIds: NodeId[];
      entries: PreparedNode[];
      result?: SolveResult;
    }[] = [];
    const partOfGroup = new Map<number, (typeof parts)[number]>();
    const partOfLone = new Map<NodeId, (typeof parts)[number]>();
    for (const node of Object.values(def.nodes) as NodeData[]) {
      const group = wired.groupOf.get(node.id);
      const entry = prepared.entryOf.get(node.id);
      let part = group === undefined ? undefined : partOfGroup.get(group);
      if (part === undefined) {
        // A node no wire names and no declaration describes has nothing to solve.
        if (group === undefined && entry === undefined) continue;
        parts.push(
          (part = {
            first: node.id,
            group,
            nodes: [],
            nodeIds: [],
            entries: [],
          }),
        );
        if (group === undefined) partOfLone.set(node.id, part);
        else partOfGroup.set(group, part);
      }
      part.nodes.push(node);
      part.nodeIds.push(node.id);
      if (entry !== undefined) part.entries.push(entry);
    }
    let hasDanglingGroup = false;
    // Wires between nodes the graph does not hold are still wires to report on.
    wired.groups.forEach((_group, index) => {
      if (!partOfGroup.has(index)) {
        hasDanglingGroup = true;
        const part = {
          first: undefined,
          group: index,
          nodes: [],
          nodeIds: [],
          entries: [],
        };
        parts.push(part);
        partOfGroup.set(index, part);
      }
    });
    partCount = parts.length;
    const nextParts =
      keeping === undefined ? undefined : new Map<NodeId, KeptPartSolve>();
    solvedAgain = keeping === undefined ? undefined : new Set<NodeId>();
    const nextResolved =
      keeping === undefined
        ? undefined
        : new Map<string, NodeSchema | undefined>();
    const partDef = (part: (typeof parts)[number]): GraphDef => {
      const group =
        part.group === undefined ? undefined : wired.groups[part.group]!;
      return {
        ...def,
        nodes: byId(part.nodes),
        links: byId(group?.links),
        nets: byId(group?.nets),
        reroutes: byId(group?.reroutes),
      } as GraphDef;
    };
    for (const part of parts) {
      const before =
        part.first === undefined ? undefined : priorParts?.get(part.first);
      if (
        before !== undefined &&
        !before.mark.asked &&
        before.entries.length === part.entries.length &&
        before.entries.every((entry, index) => entry === part.entries[index]) &&
        [...before.resolved].every(([type, schema]) => resolve(type) === schema)
      ) {
        part.result = before.result;
        reused = true;
        nextParts!.set(part.first!, before);
        for (const [type, schema] of before.resolved)
          nextResolved!.set(type, schema);
        continue;
      }
      solved = true;
      for (const node of part.nodes) solvedAgain?.add(node.id);
      if (live === undefined || part.first === undefined) {
        part.result = solvePreparedGraphTypes(
          partDef(part),
          resolve,
          lasting,
          tablesOf(part.entries, connectivityOf, lasting),
        );
        continue;
      }
      live.askedParts.delete(part.first);
      const kept = solvePartThrough(
        partDef(part),
        part.entries,
        live,
        part.first,
      );
      part.result = kept.result;
      nextParts!.set(part.first, kept);
      for (const [type, schema] of kept.resolved)
        nextResolved!.set(type, schema);
    }
    keptParts = nextParts;
    if (keeping !== undefined && !hasDanglingGroup) {
      partPlansOut = parts.map((part) => ({
        first: part.first!,
        group: part.group,
        nodeIds: part.nodeIds,
      }));
      const fg = new Map<number, NodeId>();
      for (const part of parts)
        if (part.group !== undefined && part.first !== undefined)
          fg.set(part.group, part.first);
      partFirstOfGroupOut = fg;
      partResolvedOut = nextResolved;
    }
    partResultsInOrder = parts.map((part) => part.result!);
    resultOfGroup = (group) => partOfGroup.get(group)?.result;
    resultOfLone = (node) => partOfLone.get(node)?.result;
  }
  if (solved) noteWork("typeSolves");
  keep(
    keptParts,
    solvedAgain,
    partPlansOut,
    partFirstOfGroupOut,
    partResolvedOut,
  );
  let nothing: SolveResult | undefined;
  const none = (): SolveResult =>
    (nothing ??= uncounted(() =>
      solvePreparedGraphTypes(
        { ...def, nodes: {}, links: {}, nets: {}, reroutes: {} },
        resolve,
        lasting,
        tablesOf([], connectivityOf, lasting),
      ),
    ));
  const of = (node: NodeId): SolveResult => {
    const group = wired.groupOf.get(node);
    return (
      (group === undefined ? resultOfLone(node) : resultOfGroup(group)) ??
      none()
    );
  };
  let linkVerdicts: Map<LinkId, EdgeVerdict> | undefined;
  let netSinkVerdicts: Map<string, EdgeVerdict> | undefined;
  let diagnostics: Diagnostic[] | undefined;
  const result: SolveResult = {
    resolutionOf: (node, templateId) => of(node).resolutionOf(node, templateId),
    replacementInputTypeOf: (node, port, removeProjectedBinding) =>
      of(node).replacementInputTypeOf(node, port, removeProjectedBinding),
    portTypeOf: (node, side, port, namespaceVariables) =>
      of(node).portTypeOf(node, side, port, namespaceVariables),
    incomingCardinalityOf: (node, port) =>
      of(node).incomingCardinalityOf(node, port),
    inputIsInactive: (node, port) => of(node).inputIsInactive(node, port),
    itemCountOf: (node, side, port) => of(node).itemCountOf(node, side, port),
    listCountOf: (node, side, port) => of(node).listCountOf(node, side, port),
    listCountFactOf: (node, side, port) =>
      of(node).listCountFactOf(node, side, port),
    listCountFilesOf: (node, side, port) =>
      of(node).listCountFilesOf(node, side, port),
    listCountEstimateReadOf: (node, side, port) =>
      of(node).listCountEstimateReadOf(node, side, port),
    projectedInputTypeOf: () => undefined,
    fanTypeOf: () => undefined,
    get linkVerdicts() {
      return (linkVerdicts ??= new Map(
        partResultsInOrder.flatMap((part) => [...part.linkVerdicts]),
      ));
    },
    get netSinkVerdicts() {
      return (netSinkVerdicts ??= new Map(
        partResultsInOrder.flatMap((part) => [...part.netSinkVerdicts]),
      ));
    },
    get diagnostics() {
      return (diagnostics ??= partResultsInOrder.flatMap(
        (part) => part.diagnostics,
      ));
    },
  };
  if (comparingPrepared && (partCount > 1 || reused)) {
    const whole = uncounted(() =>
      solvePreparedGraphTypes(
        def,
        resolve,
        lasting,
        tablesOf(prepared.entries, connectivityOf, lasting),
      ),
    );
    const text = (from: SolveResult): string =>
      JSON.stringify([
        prepared.entries.map((entry) => [
          entry.node.id,
          [...entry.inputs.keys()].map((port) => [
            from.portTypeOf(entry.node.id, "input", port),
            from.incomingCardinalityOf(entry.node.id, port),
            from.inputIsInactive(entry.node.id, port),
          ]),
          [...entry.outputs.keys()].map((port) =>
            from.portTypeOf(entry.node.id, "output", port),
          ),
        ]),
        [...from.linkVerdicts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        [...from.netSinkVerdicts].sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
        from.diagnostics.map((diagnostic) => JSON.stringify(diagnostic)).sort(),
      ]);
    if (text(whole) !== text(result))
      throw new Error(
        `Graph '${def.id}' solved by its groups of wired nodes differs from the graph solved whole`,
      );
  }
  return result;
}

/**
 * Solve one group so that its solve can be kept: it asks whichever solve is
 * then running and holds none. Nothing here may be made inside a solve, or
 * the kept group would hold that solve and through it the one before.
 */
function solvePartThrough(
  def: GraphDef,
  entries: readonly PreparedNode[],
  live: SolveLive,
  first: NodeId,
): KeptPartSolve {
  const mark = { asked: false };
  const resolved = new Map<string, NodeSchema | undefined>();
  const through = solveOptionsThrough(live, first, mark);
  const result = solvePreparedGraphTypes(
    def,
    resolverThrough(live, resolved),
    through,
    tablesOf(entries, (nodeId) => connectivityThrough(live, nodeId), through),
  );
  return { entries, mark, resolved, result };
}

/** The options a kept solve of one group reads: each provider asks the solve then running and marks the group as having asked. */
function solveOptionsThrough(
  live: SolveLive,
  first: NodeId,
  mark: { asked: boolean },
): SolveOptions {
  const through: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(live.options)) {
    if (SOLVE_ONLY_OPTIONS.has(key)) continue;
    // The wiring and the declarations of a group's own nodes are part of what makes it the same group.
    through[key] =
      typeof value !== "function"
        ? value
        : (...args: unknown[]): unknown => {
            if (
              key !== "connectivityOf" &&
              key !== "resolveNode" &&
              key !== "onWork"
            ) {
              mark.asked = true;
              live.askedParts.add(first);
            }
            return (
              live.options as unknown as Record<
                string,
                ((...all: unknown[]) => unknown) | undefined
              >
            )[key]?.(...args);
          };
  }
  return through as SolveOptions;
}

/** The resolver a kept solve of one group reads: it asks the solve then running and records each declaration it was given. */
function resolverThrough(
  live: SolveLive,
  resolved: Map<string, NodeSchema | undefined>,
): SchemaResolver {
  return Object.assign(
    (type: string) => {
      const schema = live.resolve(type);
      resolved.set(type, schema);
      return schema;
    },
    {
      get typeDisplayNames() {
        return live.resolve.typeDisplayNames;
      },
      typeAcceptance: () => live.resolve.typeAcceptance?.(),
      forEditorRole: (role: string) => live.resolve.forEditorRole?.(role),
    },
  ) as SchemaResolver;
}

function isProviderPreparedNode(
  declared: NodeSchema | undefined,
  entry: PreparedNode | undefined,
): boolean {
  if (declared === undefined && entry === undefined) return true;
  if (entry === undefined) return true;
  return entry.mark.asked || entry.mark.reads.length > 0;
}

function isDerivedPreparedNode(
  node: NodeData,
  declared: NodeSchema | undefined,
  entry: PreparedNode | undefined,
): boolean {
  if (subgraphDefIdOf(node.type) !== undefined) return true;
  if (declared !== undefined && primitiveOf(declared) !== undefined)
    return true;
  return entry !== undefined && entry.schema !== declared;
}

function prepareNodes(
  def: GraphDef,
  resolve: SchemaResolver,
  options: SolveOptions,
  keeping: SolveOptions["kept"],
) {
  // Elaborate every resolvable node once; index port types by flattened id.
  const connectivityOf = options.connectivityOf ?? buildGraphConnectivity(def);
  const locale = activeLocale.get().tag;
  const plain = keeping === undefined ? undefined : plainOptionsOf(options);
  const candidate = keeping?.prior;
  const prior =
    candidate !== undefined &&
    candidate.locale === locale &&
    candidate.plain.size === plain!.size &&
    [...candidate.plain].every(
      ([key, value]) => plain!.has(key) && plain!.get(key) === value,
    )
      ? candidate
      : undefined;
  const live: SolveLive | undefined =
    keeping === undefined
      ? undefined
      : (prior?.live ?? {
          options: {},
          connectivityOf,
          resolve,
          askedNodes: new Set(),
          askedParts: new Set(),
        });
  if (live !== undefined) {
    // Without the keep itself, or each solve would hold the one before it.
    live.options = Object.fromEntries(
      Object.entries(options).filter(([key]) => !SOLVE_ONLY_OPTIONS.has(key)),
    ) as SolveOptions;
    live.connectivityOf = connectivityOf;
    live.resolve = resolve;
  }
  const prepareOne = (
    node: NodeData,
    schema: NodeSchema,
    before: PreparedNode | undefined,
    touched: boolean,
  ): PreparedNode => {
    const readsStand =
      before !== undefined &&
      !before.mark.asked &&
      before.mark.reads.every((read) =>
        Object.is(
          (
            options as unknown as Record<
              string,
              ((...all: unknown[]) => unknown) | undefined
            >
          )[read.key]?.(...read.args),
          read.answer,
        ),
      );
    if (
      before !== undefined &&
      before.node === node &&
      before.schema === schema &&
      readsStand &&
      !touched
    ) {
      if (
        comparingPrepared &&
        uncounted(() =>
          preparedText(
            prepareNode(
              schema,
              node,
              connectivityOf(node.id),
              options,
              { asked: false, reads: [] },
              undefined,
            ),
          ),
        ) !== preparedText(before)
      ) {
        throw new Error(
          `Kept port tables of node '${node.id}' differ from fresh ones`,
        );
      }
      return before;
    }
    if (live === undefined) {
      return prepareNode(
        schema,
        node,
        connectivityOf(node.id),
        options,
        { asked: false, reads: [] },
        options.onWork,
      );
    }
    live.askedNodes.delete(node.id);
    const mark = {
      asked: false,
      reads: [] as PreparedProviderRead[],
      preparing: true,
    };
    let entry: PreparedNode;
    try {
      entry = prepareNode(
        schema,
        node,
        connectivityThrough(live, node.id),
        optionsThrough(live, node.id, mark),
        mark,
        options.onWork,
      );
    } finally {
      mark.preparing = false;
    }
    // A node whose provider answer is a new but equal value still leaves its group's solve standing when its port tables match.
    if (
      before !== undefined &&
      before.node === node &&
      before.schema === schema &&
      !touched &&
      preparedText(entry) === preparedText(before)
    )
      return before;
    return entry;
  };

  const canIncremental =
    prior !== undefined &&
    live !== undefined &&
    options.onWork === undefined &&
    keeping?.touchedNodes !== undefined &&
    !keeping.touchedNodes.all &&
    (options.resolveNode === undefined ||
      keeping.standardResolveNode === true) &&
    prior.defNodes !== undefined &&
    prior.nodeIds !== undefined &&
    prior.entries !== undefined &&
    prior.entryIndexById !== undefined &&
    prior.catalogSchemas !== undefined &&
    prior.providerNodes !== undefined &&
    prior.derivedNodes !== undefined &&
    [...prior.catalogSchemas].every(
      ([type, schema]) => resolve(type) === schema,
    );

  if (canIncremental) {
    const priorNodeIds = prior!.nodeIds!;
    let sameNodeKeys = prior!.defNodes === def.nodes;
    const changedNodeIds: NodeId[] = [];
    if (!sameNodeKeys) {
      const currentKeys = Object.keys(def.nodes) as NodeId[];
      if (currentKeys.length === priorNodeIds.length) {
        sameNodeKeys = true;
        for (let i = 0; i < currentKeys.length; i++) {
          const id = currentKeys[i]!;
          if (id !== priorNodeIds[i]) {
            sameNodeKeys = false;
            break;
          }
          if (prior!.defNodes![id] !== def.nodes[id]) changedNodeIds.push(id);
        }
      }
    }
    if (sameNodeKeys) {
      const toCheck = new Set<NodeId>(changedNodeIds);
      for (const rawId of keeping!.touchedNodes!.nodes) {
        const id = rawId as NodeId;
        if (Object.hasOwn(def.nodes, id)) toCheck.add(id);
      }
      for (const id of prior!.providerNodes!) toCheck.add(id);
      if (keeping!.graphsStand !== true) {
        for (const id of prior!.derivedNodes!) toCheck.add(id);
      }
      for (const id of live!.askedNodes)
        if (Object.hasOwn(def.nodes, id)) toCheck.add(id);

      let layoutConsistent = true;
      const updated = new Map<NodeId, PreparedNode>();
      const dirtyPartNodes = new Set<NodeId>(changedNodeIds);
      let nextCatalog: Map<string, NodeSchema | undefined> | undefined;
      let nextProvider: Set<NodeId> | undefined;
      let nextDerived: Set<NodeId> | undefined;

      for (const id of toCheck) {
        const node = def.nodes[id]!;
        const declared =
          subgraphDefIdOf(node.type) === undefined
            ? resolve(node.type)
            : undefined;
        if (
          subgraphDefIdOf(node.type) === undefined &&
          !prior!.catalogSchemas!.has(node.type)
        ) {
          nextCatalog ??= new Map(prior!.catalogSchemas!);
          nextCatalog.set(node.type, declared);
        }
        const schema =
          options.resolveNode === undefined
            ? declared
            : options.resolveNode(node);
        const priorIndex = prior!.entryIndexById!.get(id);
        if ((priorIndex !== undefined) !== (schema !== undefined)) {
          layoutConsistent = false;
          break;
        }
        if (schema === undefined) {
          if (!prior!.providerNodes!.has(id)) {
            nextProvider ??= new Set(prior!.providerNodes!);
            nextProvider.add(id);
          }
          const derived = isDerivedPreparedNode(node, declared, undefined);
          if (derived !== prior!.derivedNodes!.has(id)) {
            nextDerived ??= new Set(prior!.derivedNodes!);
            if (derived) nextDerived.add(id);
            else nextDerived.delete(id);
          }
          continue;
        }
        const before = prior!.nodes.get(id);
        const entry = prepareOne(node, schema, before, keeping!.touched(id));
        if (entry !== before) {
          updated.set(id, entry);
          dirtyPartNodes.add(id);
        }
        const prov = isProviderPreparedNode(declared, entry);
        if (prov !== prior!.providerNodes!.has(id)) {
          nextProvider ??= new Set(prior!.providerNodes!);
          if (prov) nextProvider.add(id);
          else nextProvider.delete(id);
        }
        const derived = isDerivedPreparedNode(node, declared, entry);
        if (derived !== prior!.derivedNodes!.has(id)) {
          nextDerived ??= new Set(prior!.derivedNodes!);
          if (derived) nextDerived.add(id);
          else nextDerived.delete(id);
        }
      }

      if (layoutConsistent) {
        if (comparingPrepared) {
          for (const id of priorNodeIds) {
            if (toCheck.has(id)) continue;
            const node = def.nodes[id]!;
            const before = prior!.nodes.get(id);
            const schema = uncounted(() =>
              options.resolveNode === undefined
                ? resolve(node.type)
                : options.resolveNode(node),
            );
            if (
              before === undefined ||
              before.node !== node ||
              schema === undefined ||
              (!prior!.derivedNodes!.has(id) && before.schema !== schema)
            ) {
              throw new Error(
                `Kept port tables of untouched node '${id}' lost schema or node identity`,
              );
            }
            if (
              uncounted(() =>
                preparedText(
                  prepareNode(
                    schema,
                    node,
                    connectivityOf(id),
                    options,
                    { asked: false, reads: [] },
                    undefined,
                  ),
                ),
              ) !== preparedText(before)
            ) {
              throw new Error(
                `Kept port tables of untouched node '${id}' differ from fresh ones`,
              );
            }
          }
        }
        if (updated.size === 0) {
          return {
            connectivityOf,
            entries: prior!.entries as PreparedNode[],
            entryOf: prior!.nodes,
            live,
            prior,
            locale,
            plain,
            keptNodes: prior!.nodes,
            nodeIds: priorNodeIds,
            entryIndexById: prior!.entryIndexById,
            catalogSchemas: nextCatalog ?? prior!.catalogSchemas,
            providerNodes: nextProvider ?? prior!.providerNodes,
            derivedNodes: nextDerived ?? prior!.derivedNodes,
            sameNodeKeys: true,
            dirtyPartNodes,
          };
        }
        const nextNodes = new Map(prior!.nodes);
        const nextEntries = prior!.entries!.slice();
        for (const [id, entry] of updated) {
          nextNodes.set(id, entry);
          nextEntries[prior!.entryIndexById!.get(id)!] = entry;
        }
        return {
          connectivityOf,
          entries: nextEntries,
          entryOf: nextNodes,
          live,
          prior,
          locale,
          plain,
          keptNodes: nextNodes,
          nodeIds: priorNodeIds,
          entryIndexById: prior!.entryIndexById,
          catalogSchemas: nextCatalog ?? prior!.catalogSchemas,
          providerNodes: nextProvider ?? prior!.providerNodes,
          derivedNodes: nextDerived ?? prior!.derivedNodes,
          sameNodeKeys: true,
          dirtyPartNodes,
        };
      }
    }
  }

  const keptNodes =
    keeping === undefined ? undefined : new Map<NodeId, PreparedNode>();
  const nodeIds = keeping === undefined ? undefined : ([] as NodeId[]);
  const entryIndexById =
    keeping === undefined ? undefined : new Map<NodeId, number>();
  const catalogSchemas =
    keeping === undefined
      ? undefined
      : new Map<string, NodeSchema | undefined>();
  const providerNodes = keeping === undefined ? undefined : new Set<NodeId>();
  const derivedNodes = keeping === undefined ? undefined : new Set<NodeId>();
  const entries: PreparedNode[] = [];
  const entryOf = new Map<NodeId, PreparedNode>();
  for (const node of Object.values(def.nodes) as NodeData[]) {
    options.onWork?.("node");
    nodeIds?.push(node.id);
    const declared =
      keeping === undefined || subgraphDefIdOf(node.type) !== undefined
        ? undefined
        : resolve(node.type);
    if (
      catalogSchemas !== undefined &&
      subgraphDefIdOf(node.type) === undefined &&
      !catalogSchemas.has(node.type)
    ) {
      catalogSchemas.set(node.type, declared);
    }
    const schema =
      options.resolveNode === undefined
        ? (declared ?? resolve(node.type))
        : options.resolveNode(node);
    if (!schema) {
      providerNodes?.add(node.id);
      if (
        derivedNodes !== undefined &&
        isDerivedPreparedNode(node, declared, undefined)
      )
        derivedNodes.add(node.id);
      continue; // structural validators own "unresolvable type"
    }
    const before = prior?.nodes.get(node.id);
    const entry = prepareOne(
      node,
      schema,
      before,
      keeping !== undefined && keeping.touched(node.id),
    );
    if (providerNodes !== undefined && isProviderPreparedNode(declared, entry))
      providerNodes.add(node.id);
    if (
      derivedNodes !== undefined &&
      isDerivedPreparedNode(node, declared, entry)
    )
      derivedNodes.add(node.id);
    keptNodes?.set(node.id, entry);
    entryIndexById?.set(node.id, entries.length);
    entries.push(entry);
    entryOf.set(node.id, entry);
  }
  return {
    connectivityOf,
    entries,
    entryOf,
    live,
    prior,
    locale,
    plain,
    keptNodes,
    nodeIds,
    entryIndexById,
    catalogSchemas,
    providerNodes,
    derivedNodes,
    sameNodeKeys: false,
    dirtyPartNodes: undefined,
  };
}

/**
 * The port tables of some nodes, by node, as the solve reads them. Absence
 * metadata rides along: which outputs may deliberately emit no value, and
 * which inputs declare on_absent='fail' - the edge walk warns where they
 * meet (legal, but worth surfacing: solve.maybeAbsent).
 */
function tablesOf(
  entries: readonly PreparedNode[],
  connectivityOf: (nodeId: NodeId) => Connectivity,
  options: SolveOptions,
) {
  const nodePorts: {
    readonly node: NodeId;
    readonly inputs: ReadonlyMap<string, TypeExpr>;
    readonly outputs: ReadonlyMap<string, TypeExpr>;
    readonly slots: readonly ElaboratedInput[];
  }[] = [];
  const inactiveOutputs = new Set<string>();
  const optionalOutputs = new Map<NodeId, Set<string>>();
  const failInputs = new Map<NodeId, Set<string>>();
  const wholeListInputs = new Map<NodeId, Map<string, true | string>>();
  const inputLabels = new Map<NodeId, Map<string, string>>();
  const fileRows = new Map<NodeId, Map<string, InputSpec>>();
  const outputLabels = new Map<NodeId, Map<string, string>>();
  const dormantInputs = new Map<NodeId, (port: string) => boolean>();
  const schemas = new Map<NodeId, NodeSchema>();
  const countInputs = new Map<NodeId, ReadonlyMap<string, ElaboratedInput>>();
  const countOutputs = new Map<NodeId, ReadonlyMap<string, ElaboratedOutput>>();
  const countPaths = new Map<
    NodeId,
    NonNullable<ReturnType<typeof elaborateInterface>["countPathConditions"]>
  >();
  const nodeTitles = new Map<NodeId, string>();
  const knownOutputs = new Map<NodeId, Set<string>>();
  const selectors = new Map<NodeId, NodeSelectorSpec>();
  for (const entry of entries) {
    const { node, schema } = entry;
    schemas.set(node.id, schema);
    nodeTitles.set(node.id, node.title ?? schema.displayName);
    const e = entry.elaborated;
    if (e.countPathConditions !== undefined)
      countPaths.set(node.id, e.countPathConditions);
    countInputs.set(node.id, entry.countInputs);
    countOutputs.set(node.id, entry.countOutputs);
    dormantInputs.set(node.id, (port) => {
      if (
        elabInputsOf(e).some(
          (item) => item.address.port === port && item.apiName !== undefined,
        )
      )
        return false;
      const census = elaborateInterface(schema, node, connectivityOf(node.id), {
        ...options,
        includeDormant: true,
        inputPort: port,
        inputContext: e,
      });
      return elabInputsOf(census).some(
        (item) => item.address.port === port && item.inactiveOption === true,
      );
    });
    inputLabels.set(node.id, entry.inputLabels);
    if (schema.selector !== undefined) selectors.set(node.id, schema.selector);
    if (entry.fileRows !== undefined) fileRows.set(node.id, entry.fileRows);
    if (entry.wholeListInputs !== undefined)
      wholeListInputs.set(node.id, entry.wholeListInputs);
    if (entry.failInputs !== undefined)
      failInputs.set(node.id, entry.failInputs);
    if (entry.outputLabels !== undefined)
      outputLabels.set(node.id, entry.outputLabels);
    if (entry.knownOutputs !== undefined)
      knownOutputs.set(node.id, entry.knownOutputs);
    if (entry.optionalOutputs !== undefined)
      optionalOutputs.set(node.id, entry.optionalOutputs);
    for (const key of entry.inactiveOutputs) inactiveOutputs.add(key);
    nodePorts.push({
      node: node.id,
      inputs: entry.inputs,
      outputs: entry.outputs,
      slots: entry.slots,
    });
  }
  return {
    connectivityOf,
    nodePorts,
    inactiveOutputs,
    optionalOutputs,
    failInputs,
    wholeListInputs,
    inputLabels,
    fileRows,
    outputLabels,
    dormantInputs,
    schemas,
    countInputs,
    countOutputs,
    countPaths,
    nodeTitles,
    knownOutputs,
    selectors,
  };
}

function solvePreparedGraphTypes(
  def: GraphDef,
  resolve: SchemaResolver,
  options: SolveOptions,
  prepared: ReturnType<typeof tablesOf>,
): SolveResult {
  const {
    connectivityOf,
    nodePorts,
    inactiveOutputs,
    optionalOutputs,
    failInputs,
    wholeListInputs,
    inputLabels,
    fileRows,
    outputLabels,
    dormantInputs,
    schemas,
    countInputs,
    countOutputs,
    countPaths,
    nodeTitles,
    knownOutputs,
    selectors,
  } = prepared;
  const words = (
    type: TypeExpr,
    form?: "value" | "name" | "plural" | "one",
  ): string => typeProblemWords(type, form, resolve.typeDisplayNames);
  const sameNameRefusal = (
    expected: TypeExpr,
    actual: TypeExpr,
  ): string | undefined => {
    const expectedIds = atomNamesOf(expected);
    const actualIds = atomNamesOf(actual);
    if (
      !expectedIds?.length ||
      !actualIds?.length ||
      words(expected, "name") !== words(actual, "name")
    )
      return undefined;
    const owners = typeListOwners(
      [...expectedIds, ...actualIds],
      resolve.typeDisplayNames,
    );
    if (owners.size === 0) return undefined;
    const describe = (ids: readonly string[]) =>
      ids
        .map(
          (id) =>
            `${words(typeExprFromTypeId(id))}${owners.has(id) ? ` from ${owners.get(id)}` : ""}`,
        )
        .join(" or ");
    return `Expected ${describe(expectedIds)}; got ${describe(actualIds)}.`;
  };
  const typeDescription = (...types: readonly TypeExpr[]): string =>
    [...new Set(types.flatMap((type) => atomNamesOf(type) ?? []))].join(", ");
  const diagnostics: Diagnostic[] = [];
  const linkVerdicts = new Map<LinkId, EdgeVerdict>();
  const netSinkVerdicts = new Map<string, EdgeVerdict>();
  const vars = new VarStore();
  const typeAcceptance = resolve.typeAcceptance?.();
  const portTypes = new Map<NodeId, PortTypes>();
  const declaredPortTypes = new Map<NodeId, PortTypes>();
  const unselectedChoices = new Set<VarKey>();
  const specializedSlots: {
    node: NodeId;
    ref: PortRef;
    selectedType: TypeExpr;
    variants: readonly { readonly key: string; readonly type: TypeExpr }[];
  }[] = [];
  const inactiveInputs = new Set<string>();
  for (const entry of nodePorts) {
    const node = entry.node;
    const inputs = new Map(entry.inputs);
    const outputs = new Map(entry.outputs);
    const slotBindings: {
      readonly templateId: string;
      readonly type: TypeExpr;
      readonly source: SlotBindingSource;
    }[] = [];
    for (const item of entry.slots) {
      const key = item.address.port;
      const selectedSlot =
        item.spec.sharedKind ??
        (item.origin.kind === "slot" ? item.origin : undefined);
      if (
        item.origin.kind === "slot" &&
        (item.origin.selected === undefined ||
          options.unboundSlot?.(node, key)) &&
        item.origin.typeTemplateId !== undefined &&
        item.origin.variants !== undefined
      ) {
        unselectedChoices.add(varKeyOf(node, item.origin.typeTemplateId));
        inputs.set(key, {
          kind: "variable",
          templateId: item.origin.typeTemplateId,
          allowedTypes: item.origin.variants.map(({ type }) => type),
        });
      } else if (selectedSlot?.selected !== undefined) {
        const selected = selectedSlot.selected;
        const variant = selectedSlot.variants?.find(
          (candidate) => candidate.key === selected,
        );
        if (variant) {
          const ref = { node, port: asPortId(key) };
          specializedSlots.push({
            node,
            ref,
            selectedType: variant.type,
            variants: selectedSlot.variants!,
          });
          if (
            item.origin.kind === "slot" &&
            item.origin.typeTemplateId !== undefined
          ) {
            slotBindings.push({
              templateId: item.origin.typeTemplateId,
              type: variant.type,
              source: { ref, variant: selected },
            });
          }
        }
      }
    }
    // Register every variable occurrence (including variables nested inside
    // list elements) so unlinked variables still answer resolutionOf, and
    // multi-declaration domains intersect up front.
    for (const type of [...inputs.values(), ...outputs.values()]) {
      for (const v of nestedVariablesOf(type)) {
        vars.ensure(varKeyOf(node, v.templateId), v, {
          kind: "node",
          node,
          templateId: v.templateId,
        });
      }
    }
    for (const binding of slotBindings) {
      const key = varKeyOf(node, binding.templateId);
      // A count-bound output family may currently have zero members, leaving
      // no elaborated variable occurrence even though the slot still binds it.
      vars.ensure(
        key,
        { kind: "variable", templateId: binding.templateId },
        {
          kind: "node",
          node,
          templateId: binding.templateId,
        },
      );
      const typeId = canonicalTypeIdOf(binding.type);
      if (typeId !== undefined) vars.bind(key, typeId, binding.source);
    }
    declaredPortTypes.set(node, {
      inputs: new Map(inputs),
      outputs: new Map(outputs),
    });
    if (slotBindings.length > 0) {
      const bindings = new Map(
        slotBindings.map(({ templateId, type }) => [templateId, type]),
      );
      for (const [key, type] of inputs)
        inputs.set(key, substituteTypeBindings(type, bindings));
      for (const [key, type] of outputs)
        outputs.set(key, substituteTypeBindings(type, bindings));
    }
    portTypes.set(node, { inputs, outputs });
  }

  const rowLabel = (
    ref: PortRef,
    side: "input" | "output",
  ): string | undefined => {
    const label = (side === "input" ? inputLabels : outputLabels)
      .get(ref.node)
      ?.get(ref.port);
    if (label !== undefined) return label;
    const schema = schemas.get(ref.node);
    const spec =
      schema === undefined
        ? undefined
        : (side === "input" ? inputsOf(schema) : outputsOf(schema)).find(
            (row) => row.id === ref.port,
          );
    return spec?.displayName;
  };
  /** A row as its chip, typed by its pin; a row the node no longer draws keeps its stored name. */
  const rowName = (
    ref: PortRef,
    side: "input" | "output",
    label = rowLabel(ref, side),
  ): MessageName | string => {
    if (label === undefined) return `a connected ${side}`;
    const type = portTypes
      .get(ref.node)
      ?.[side === "input" ? "inputs" : "outputs"].get(ref.port);
    return messageName(
      side,
      label,
      type === undefined ? undefined : canonicalTypeIdOf(type),
    );
  };
  const capitalized = (text: string): string =>
    text.charAt(0).toUpperCase() + text.slice(1);
  const nodeName = (node: NodeId): MessageName | string => {
    const title = nodeTitles.get(node);
    return title === undefined
      ? "the connected node"
      : messageName("node", title);
  };
  const sourceName = (
    ref: PortRef,
    side: "input" | "output" = "output",
  ): MessageParts =>
    (side === "output" ? outputLabels : inputLabels).get(ref.node)?.size === 1
      ? messageParts(nodeName(ref.node))
      : names`${rowName(ref, side)} of ${nodeName(ref.node)}`;
  /**
   * "Input needs X, but producer sends Y", or without the types when either
   * has no words but its canonical id: the rows' pin colors still differ.
   */
  const needsButSends = (
    to: PortRef,
    producer: MessageParts,
    toType: TypeExpr,
    fromType: TypeExpr,
    toForm?: "value" | "one",
    fromForm?: "value" | "one",
  ): MessageParts =>
    typeHasProblemWords(toType, resolve.typeDisplayNames) &&
    typeHasProblemWords(fromType, resolve.typeDisplayNames)
      ? names`${rowName(to, "input")} needs ${words(toType, toForm)}, but ${producer} sends ${words(fromType, fromForm)}.`
      : names`${rowName(to, "input")} cannot take ${producer}.`;
  const problem = (
    severity: Diagnostic["severity"],
    code: string,
    ref: PortRef,
    side: "input" | "output",
    nodeMessage: string | MessageParts,
    rest: Pick<Diagnostic, "accessibleDescription" | "anchor" | "data"> = {},
  ): Diagnostic => {
    const parts = messageParts(nodeMessage);
    const title = nodeTitles.get(ref.node);
    const full = messageParts(
      title === undefined ? "Node" : messageName("node", title),
      ": ",
      parts,
    );
    return diag(severity, "schema", code, messagePlainText(full), {
      ...rest,
      messageParts: full,
      anchor: { ...rest.anchor, port: ref },
      refs: [
        {
          graphId: def.id,
          nodeId: ref.node,
          portId: ref.port,
          direction: side,
        },
      ],
      data: {
        ...rest.data,
        nodeMessage: messagePlainText(parts),
        nodeMessageParts: parts,
      },
    });
  };

  const typeAt = (
    ref: PortRef,
    side: "input" | "output",
  ): TypeExpr | undefined => {
    const entry = portTypes.get(ref.node);
    if (!entry) return undefined;
    const key = ref.port;
    return (side === "input" ? entry.inputs : entry.outputs).get(key);
  };

  const outward: { key: VarKey; atoms: readonly string[]; type: TypeExpr }[] =
    [];
  const constrainBoundary = (
    node: NodeId,
    inner: TypeExpr | undefined,
    outer: TypeExpr,
  ): void => {
    if (inner?.kind === "variable") {
      const key = varKeyOf(node, inner.templateId);
      const atoms = atomNamesOf(outer);
      if (atoms !== undefined && vars.resolutionOf(key).kind !== "resolved")
        outward.push({ key, atoms, type: outer });
    } else if (
      (inner?.kind === "list" ||
        inner?.kind === "asset" ||
        inner?.kind === "stream") &&
      inner.kind === outer.kind
    ) {
      constrainBoundary(node, inner.element, outer.element);
    } else if (
      inner?.kind === "tuple" &&
      outer.kind === "tuple" &&
      inner.elements.length === outer.elements.length
    ) {
      inner.elements.forEach((element, i) =>
        constrainBoundary(node, element, outer.elements[i]!),
      );
    }
  };
  const substitute = (
    type: TypeExpr,
    node: NodeId,
    variableKeys?: ReadonlyMap<string, VarKey>,
    namespaceVariables = false,
  ): TypeExpr => {
    if (
      namespaceVariables &&
      type.kind === "record" &&
      type.templateId !== undefined
    )
      return { ...type, templateId: `${node}:${type.templateId}` };
    if (type.kind === "tuple")
      return {
        ...type,
        elements: type.elements.map((element) =>
          substitute(element, node, variableKeys, namespaceVariables),
        ),
      };
    if (type.kind === "tuple_element" && type.element !== undefined) {
      const element = substitute(
        type.element,
        node,
        variableKeys,
        namespaceVariables,
      );
      if (element.kind === "tuple" && typeof type.index === "number") {
        return (
          element.elements[
            type.index < 0 ? element.elements.length + type.index : type.index
          ] ?? { ...type, element }
        );
      }
      return { ...type, element };
    }
    if (type.kind === "list" || type.kind === "asset" || type.kind === "stream")
      return {
        ...type,
        element: substitute(
          type.element,
          node,
          variableKeys,
          namespaceVariables,
        ),
      };
    if (type.kind !== "variable") return type;
    const key =
      variableKeys === undefined
        ? varKeyOf(node, type.templateId)
        : variableKeys.get(type.templateId);
    if (key === undefined) return type;
    const resolution = vars.resolutionOf(key);
    if (resolution.kind === "resolved")
      return (
        vars.find(key).recordTypes.get(resolution.name) ??
        (resolution.name === "*"
          ? { kind: "wildcard" }
          : typeExprFromTypeId(resolution.name))
      );
    if (namespaceVariables) {
      const { owner, domain, recordTypes } = vars.find(key);
      const templateId =
        owner.kind === "node"
          ? `${owner.node}:${owner.templateId}`
          : `${owner.to.node}:${owner.to.port}`;
      return {
        ...type,
        templateId,
        ...(domain?.size
          ? {
              allowedTypes: [...domain].map(
                (name) => recordTypes.get(name) ?? typeExprFromTypeId(name),
              ),
            }
          : {}),
      };
    }
    if (resolution.kind === "ambiguous")
      return { kind: "union", names: resolution.names };
    if (
      (variableKeys !== undefined || unselectedChoices.has(key)) &&
      resolution.kind === "unconstrained"
    ) {
      const root = vars.find(key);
      if (root.domain !== undefined) {
        return {
          ...type,
          allowedTypes: [...root.domain].map(
            (name) => root.recordTypes.get(name) ?? typeExprFromTypeId(name),
          ),
        };
      }
    }
    return type;
  };
  const dependentEdges: {
    fromType: TypeExpr;
    toType: TypeExpr;
    from: PortRef;
    to: PortRef;
    source: EdgeSource;
    signature?: string;
  }[] = [];
  const hasTuple = (type: TypeExpr): boolean =>
    type.kind === "tuple" ||
    type.kind === "tuple_element" ||
    ((type.kind === "list" ||
      type.kind === "asset" ||
      type.kind === "stream") &&
      hasTuple(type.element));
  const hasVariable = (type: TypeExpr): boolean =>
    [...nestedVariablesOf(type)].length > 0;

  // -- 2. Process type-carrying edges.
  //
  // One source may be constrained SEVERAL times (a link fed by a selector
  // output checks against every candidate branch), so verdicts are
  // sticky-worst: mismatch > unknown > ok. Single-constraint sources behave
  // exactly as before.
  const verdictRank: Record<EdgeVerdict, number> = {
    ok: 0,
    unknown: 1,
    mismatch: 2,
  };
  const setVerdict = (source: EdgeSource, verdict: EdgeVerdict): void => {
    if (source.kind === "link") {
      const prev = linkVerdicts.get(source.id);
      if (prev === undefined || verdictRank[verdict] > verdictRank[prev])
        linkVerdicts.set(source.id, verdict);
    } else if (source.kind === "net") {
      const key = netSinkKey(source.id, source.sinkIndex);
      const prev = netSinkVerdicts.get(key);
      if (prev === undefined || verdictRank[verdict] > verdictRank[prev])
        netSinkVerdicts.set(key, verdict);
    }
  };

  // Types fed INTO a variable input, kept per node apart from the class
  // domain. The engine binds each node from its own inputs and refuses the
  // run when they disagree; a class conflict that comes only from an
  // allowlist, a stored slot choice or a downstream input stays a warning.
  interface Feed {
    readonly key: VarKey;
    readonly to: PortRef;
    readonly source: EdgeSource;
    /** The atoms a concrete producer brings, or the variable a generic producer passes on. */
    readonly atoms?: readonly string[];
    readonly from?: VarKey;
  }
  const feeds: Feed[] = [];
  type TypeEdge = {
    from: PortRef;
    to: PortRef;
    fromType: TypeExpr;
    toType: TypeExpr;
    fromSide: "input" | "output";
    source: EdgeSource;
  };
  const typeEdges = new Map<string, TypeEdge[]>();
  const rememberEdge = (edge: TypeEdge): void => {
    const key = sourceKey(edge.source);
    let edges = typeEdges.get(key);
    if (!edges) typeEdges.set(key, (edges = []));
    edges.push(edge);
  };
  /** Links whose consumer sees several possible producers (selector candidates). */
  const branchingLinks = new Set<LinkId>();

  const admittedTypeAt = (
    from: TypeExpr | undefined,
    to: PortRef,
    type: TypeExpr | undefined,
  ): TypeExpr | undefined =>
    type !== undefined && from !== undefined
      ? admittedInputType(
          type,
          wholeListInputs.get(to.node)?.get(to.port),
          cardinalityOf(from),
        )
      : type;

  const retainInactiveInput = (
    fromType: TypeExpr | undefined,
    to: PortRef,
  ): boolean => {
    const slot = specializedSlots.find(
      (slot) => slot.node === to.node && slot.ref.port === to.port,
    );
    if (
      dormantInputs.get(to.node)?.(to.port) ||
      (slot !== undefined &&
        fromType !== undefined &&
        !typesCompatible(fromType, slot.selectedType) &&
        slot.variants.some((variant) =>
          typesCompatible(fromType, variant.type),
        ))
    ) {
      inactiveInputs.add(JSON.stringify([to.node, to.port]));
      return true;
    }
    return false;
  };

  const constrain = (
    from: PortRef,
    to: PortRef,
    source: EdgeSource,
    fromSide: "input" | "output" = "output",
  ): void => {
    // Retained outputs keep their display type, but carry no constraint
    // between an exterior consumer and the node's live shared variables.
    if (
      fromSide === "output" &&
      inactiveOutputs.has(JSON.stringify([from.node, from.port]))
    ) {
      setVerdict(source, "ok");
      return;
    }
    const fileRow =
      fromSide === "input"
        ? fileRows.get(from.node)?.get(from.port)
        : undefined;
    const fromType =
      fileRow === undefined
        ? typeAt(from, fromSide)
        : (fileTapOutput(fileRow, typeAt(to, "input"), resolve)?.type ??
          typeAt(from, fromSide));
    const toType = admittedTypeAt(fromType, to, typeAt(to, "input"));
    if (retainInactiveInput(fromType, to)) {
      setVerdict(source, "ok");
      return;
    }
    if (
      fromType !== undefined &&
      toType !== undefined &&
      (hasTuple(fromType) || hasVariable(fromType))
    )
      dependentEdges.push({ fromType, toType, from, to, source });
    if (fromType === undefined || toType === undefined) {
      setVerdict(source, "unknown");
      const missing = fromType === undefined ? from : to;
      if (portTypes.has(missing.node)) {
        // The node elaborated but this port does not currently exist
        // (inactive branch, removed member, renamed schema port).
        diagnostics.push(
          problem(
            fromType !== undefined &&
              !dormantInputs.get(missing.node)?.(missing.port)
              ? "error"
              : "warning",
            "solve.portMissing",
            missing,
            fromType === undefined ? fromSide : "input",
            names`It no longer has ${rowName(missing, fromType === undefined ? fromSide : "input", missing.port)}. A wire is still connected to it.`,
            {
              anchor:
                source.kind === "link"
                  ? { link: source.id, port: missing }
                  : { port: missing },
            },
          ),
        );
      }
      return;
    }

    // Absence advisory (schema wire v3): a maybe-absent producer feeding a
    // fail-policy input is LEGAL - the type verdict is untouched - but worth
    // surfacing before the run fails at runtime. Keyed to the traced REAL
    // producer, so the warning survives reroute chains.
    const fromKey = from.port;
    const toKey = to.port;
    if (
      fromSide === "output" &&
      optionalOutputs.get(from.node)?.has(fromKey) &&
      failInputs.get(to.node)?.has(toKey)
    ) {
      diagnostics.push(
        problem(
          "warning",
          "solve.maybeAbsent",
          to,
          "input",
          names`${rowName(to, "input")} needs a value, but ${sourceName(from, fromSide)} may send nothing.`,
          {
            anchor:
              source.kind === "link"
                ? { link: source.id, port: to }
                : { port: to },
          },
        ),
      );
    }

    rememberEdge({ from, to, fromType, toType, fromSide, source });
    // Runtime types flow from inputs to outputs. A destination accepting a
    // counterpart must not rename the producer's generic output upstream.
    if (
      hasVariable(fromType) &&
      (typeAcceptance !== undefined ||
        wholeListInputs.get(to.node)?.has(to.port) ||
        (toType.kind === "list" && toType.element.kind === "wildcard"))
    )
      return;
    unify(fromType, toType, from, to, source);
  };

  /**
   * Structural unification of one edge's endpoint types. Constructor-aware
   * and recursive: closed lists are ordinary atoms (canonical 'list<...>'
   * ids), so atom-set arithmetic handles them with exact identity; recursion
   * happens only when a list carries a variable/wildcard below it (peel the
   * constructor, unify elements). Cardinality is checked STRUCTURALLY first:
   * a definitely-list edge into a definitely-scalar input is an error
   * (mirrors backend 'list-into-scalar'/'scalar-into-list' - no implicit
   * coercion), unlike advisory atom mismatches which stay warnings.
   *
   * Known, deliberate under-constraint: an edge between an OPEN list
   * (`list<V>`) and a bare variable `U` records no domain relation (`U =
   * list<V>` is not representable in flat atom domains). The solver is
   * advisory, so under-constraining is sound - the edge just stays 'ok'.
   *
   * `allowCoercion` is the single-step budget of the engine-side asset
   * coercion (typed assets, wire v12): true on the outer edge call, and set
   * FALSE by every recursion that consumes the step (decode/lift/merge
   * peels), so asset<asset<T>> chains never pass. Peeling a SHARED
   * constructor (list-vs-list, asset-vs-asset) is free and inherits the
   * budget - that is how the elementwise lift works.
   */
  const unify = (
    fromType: TypeExpr,
    toType: TypeExpr,
    from: PortRef,
    to: PortRef,
    source: EdgeSource,
    allowCoercion = true,
    fromVariableKeys?: ReadonlyMap<string, VarKey>,
  ): void => {
    options.onWork?.("constraint");
    const origin = typeEdges
      .get(sourceKey(source))
      ?.find(
        (edge) => edge.from.node === from.node && edge.from.port === from.port,
      );
    const producer =
      source.kind === "projectedInput"
        ? messageParts("the outer input")
        : sourceName(from, origin?.fromSide);
    const recordProblem = recordConnectionProblem(fromType, toType);
    const recordMessage =
      recordProblem === undefined
        ? undefined
        : recordProblem.fields.length === 0 &&
            (fromType.kind === "record" || toType.kind === "record")
          ? `Expected ${words(recordProblem.expected)}; got ${words(recordProblem.actual!)}.`
          : names`${rowName(to, "input")} needs ${words(recordProblem.expected)}${
              recordProblem.fields.length === 0
                ? ""
                : ` in its field ${recordProblem.fields.map((field) => field.displayName || capitalized(field.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "))).join(" in field ")}`
            }, but ${producer} sends ${recordProblem.actual === undefined ? "nothing" : words(recordProblem.actual)}.`;
    // Consult the whole runtime type before peeling any constructor. An
    // atom counterpart does not imply list/asset/tuple equivalence.
    const accepted =
      allowCoercion && typeAcceptance !== undefined
        ? catalogTypesCompatible(fromType, toType, typeAcceptance)
        : undefined;
    if (accepted !== undefined) {
      setVerdict(source, accepted ? "ok" : "mismatch");
      const cf = cardinalityOf(fromType);
      const ct = cardinalityOf(toType);
      const code =
        cf === "list" && ct === "scalar"
          ? "solve.listIntoScalar"
          : cf === "scalar" && ct === "list"
            ? "solve.scalarIntoList"
            : "solve.linkMismatch";
      if (!accepted)
        diagnostics.push(
          problem(
            "error",
            code,
            to,
            "input",
            (recordProblem?.fields.length ? recordMessage : undefined) ??
              sameNameRefusal(origin?.toType ?? toType, fromType) ??
              needsButSends(to, producer, origin?.toType ?? toType, fromType),
            {
              accessibleDescription: typeDescription(
                origin?.toType ?? toType,
                fromType,
              ),
              anchor:
                source.kind === "link"
                  ? { link: source.id, port: to }
                  : { port: to },
              data: {
                sourceNode: from.node,
                sourcePort: from.port,
                inputName: capitalized(
                  rowLabel(to, "input") ?? "a connected input",
                ),
                senderName: messagePlainText(producer),
              },
            },
          ),
        );
      if (accepted && (containsRecord(fromType) || containsRecord(toType))) {
        // Keep record fields and producer bindings, not just their atom names.
        unify(fromType, toType, from, to, source, false, fromVariableKeys);
      } else if (accepted && hasVariable(toType)) {
        const admitted = (atomNamesOf(fromType) ?? []).flatMap((atom) =>
          catalogAdmittedTypeIds(atom, toType, typeAcceptance!),
        );
        if (admitted.length > 0)
          unify(
            admitted.length === 1
              ? typeExprFromTypeId(admitted[0]!)
              : { kind: "union", names: admitted },
            toType,
            from,
            to,
            source,
            false,
            fromVariableKeys,
          );
      }
      return;
    }
    if (fromType.kind === "wildcard" || toType.kind === "wildcard") {
      setVerdict(source, "ok"); // no constraint, no capture
      return;
    }

    if (
      fromType.kind !== "variable" &&
      toType.kind !== "variable" &&
      cardinalityOf(fromType) === cardinalityOf(toType)
    ) {
      if (
        recordProblem !== undefined &&
        !(allowCoercion && assetCoercible(fromType, toType))
      ) {
        setVerdict(source, "mismatch");
        diagnostics.push(
          problem(
            "warning",
            "solve.recordMismatch",
            to,
            "input",
            recordMessage!,
            {
              anchor:
                source.kind === "link"
                  ? { link: source.id, port: to }
                  : { port: to },
            },
          ),
        );
        return;
      }
      if (fromType.kind === "record" && toType.kind === "record") {
        if (toType.templateId !== undefined) {
          // The constraint checks a subset, but Change passes the whole producer record on.
          vars.constrain(
            varKeyOf(to.node, toType.templateId),
            [fromType.name],
            source,
            fromType,
          );
        }
        setVerdict(source, "ok");
        return;
      }
    }

    if (fromType.kind === "tuple" && toType.kind === "tuple") {
      if (fromType.elements.length !== toType.elements.length) {
        setVerdict(source, "mismatch");
        diagnostics.push(
          problem(
            "warning",
            "solve.tupleArity",
            to,
            "input",
            names`${rowName(to, "input")} needs a group of ${toType.elements.length} values, but ${producer} sends a group of ${fromType.elements.length}.`,
            {
              anchor: {
                ...(source.kind === "link" ? { link: source.id } : {}),
              },
            },
          ),
        );
      } else {
        fromType.elements.forEach((element, index) =>
          unify(
            element,
            toType.elements[index]!,
            from,
            to,
            source,
            allowCoercion,
            fromVariableKeys,
          ),
        );
      }
      return;
    }

    // Structural cardinality gate (variables/wildcards are 'unknown' and pass).
    // The ONE engine-side asset coercion step can legally cross cardinality
    // (decode asset<list<T>> -> list<T>; registry-gated merge
    // list<asset<T>> -> T), so a coercible edge passes the gate. Open
    // structured forms peel structurally with the step consumed; closed
    // forms resolve through the atom vocabulary.
    const cf = cardinalityOf(fromType);
    const ct = cardinalityOf(toType);
    if (cf !== "unknown" && ct !== "unknown" && cf !== ct) {
      if (allowCoercion) {
        if (fromType.kind === "asset") {
          // decode asset<X> -> X (only asset<list<...>> can reach a list
          // destination); recursion is NON-coercing: the step is spent.
          unify(
            fromType.element,
            toType,
            from,
            to,
            source,
            false,
            fromVariableKeys,
          );
          return;
        }
        if (fromType.kind === "list" && fromType.element.kind === "asset") {
          // registry-gated merge list<asset<X>> -> scalar X. Maybe-legal
          // here: the merge-provider registry is server-side, so 'ok' means
          // "no frontend-known mismatch" and backend document validation
          // owns the final refusal.
          unify(
            fromType.element.element,
            toType,
            from,
            to,
            source,
            false,
            fromVariableKeys,
          );
          return;
        }
        if (assetCoercible(fromType, toType)) {
          setVerdict(source, "ok"); // closed coercion target is exact; no domain capture needed
          return;
        }
      }
      setVerdict(source, "mismatch");
      const code =
        cf === "list" ? "solve.listIntoScalar" : "solve.scalarIntoList";
      diagnostics.push(
        problem(
          "error",
          code,
          to,
          "input",
          needsButSends(
            to,
            producer,
            toType,
            fromType,
            ct === "list" ? "value" : "one",
            cf === "list" ? "value" : "one",
          ),
          {
            accessibleDescription: typeDescription(toType, fromType),
            anchor:
              source.kind === "link"
                ? { link: source.id, port: to }
                : { port: to },
            data: {
              sourceNode: from.node,
              sourcePort: from.port,
              inputName: capitalized(
                rowLabel(to, "input") ?? "a connected input",
              ),
              senderName: messagePlainText(producer),
            },
          },
        ),
      );
      return;
    }

    const fromVar =
      fromType.kind === "variable"
        ? (fromVariableKeys?.get(fromType.templateId) ??
          varKeyOf(from.node, fromType.templateId))
        : undefined;
    const toVar =
      toType.kind === "variable"
        ? varKeyOf(to.node, toType.templateId)
        : undefined;

    // A structural consumer does not rename a generic producer's record.
    // Recheck its complete producer declaration once input bindings resolve.
    if (fromVar !== undefined && containsRecord(toType)) {
      setVerdict(source, "ok");
      return;
    }

    if (fromVar !== undefined && toVar !== undefined) {
      if (source.kind === "projectedInput" && fromVariableKeys !== undefined)
        vars.merge(toVar, fromVar, source);
      else vars.merge(fromVar, toVar, source);
      feeds.push({ key: toVar, to, source, from: fromVar });
      setVerdict(source, "ok"); // downgraded to 'mismatch' if the class conflicts
      return;
    }
    if (fromVar !== undefined || toVar !== undefined) {
      const varKey = (fromVar ?? toVar)!;
      let atoms = atomNamesOf(fromVar !== undefined ? toType : fromType);
      if (atoms === undefined) {
        // Unrestricted (or open-list) other side: no constraint, no capture.
        setVerdict(source, "ok");
        return;
      }
      if (toVar !== undefined && allowCoercion) {
        // Exact-first (backend parity): a MATCHING variable destination
        // receives the AssetRef unchanged, so the incoming type itself binds
        // the variable - an asset<X> edge next to a plain X edge on one bare
        // variable is a genuine conflict, never a silent decode. Only when
        // the variable's DECLARED allowlist cannot accept the incoming type
        // directly does the one coercion step apply: the input then resolves
        // to a coercion target and the engine decodes/lifts/merges at input
        // resolution.
        const declared = atomNamesOf(toType);
        if (
          declared !== undefined &&
          !atoms.some((n) => declared.includes(n))
        ) {
          const coerced = atoms.flatMap((n) => coercionTargetsOf(n));
          if (coerced.some((n) => declared.includes(n))) atoms = coerced;
        }
      }
      vars.constrain(
        varKey,
        atoms,
        source,
        toVar === undefined ? undefined : fromType,
      );
      // A type outside the variable's allowlist is an ordinary mismatch: a
      // registered type equivalence may still admit it on the server.
      const allowed = toVar === undefined ? undefined : atomNamesOf(toType);
      if (
        toVar !== undefined &&
        (allowed === undefined || atoms.some((n) => allowed.includes(n)))
      )
        feeds.push({ key: toVar, to, source, atoms });
      setVerdict(source, "ok"); // downgraded on conflict
      return;
    }

    // Structured-vs-structured of the SAME constructor (list or asset) where
    // at least one side is OPEN (closed structures denote atoms and fall
    // through to atom arithmetic below): peel the shared constructor and
    // unify the elements on the same edge source - this is how "asset<T>
    // binds T" works, mirroring the backend's unification through the
    // constructor.
    if (
      fromType.kind === toType.kind &&
      (fromType.kind === "list" ||
        fromType.kind === "asset" ||
        fromType.kind === "stream")
    ) {
      const a = atomNamesOf(fromType);
      const b = atomNamesOf(toType);
      if (
        a === undefined ||
        b === undefined ||
        containsRecord(fromType) ||
        containsRecord(toType) ||
        (toType.kind === "list" && toType.element.kind === "wildcard") ||
        (typeAcceptance !== undefined &&
          (hasVariable(fromType) || hasVariable(toType)))
      ) {
        // Shared-constructor peel is free: the coercion budget is inherited
        // (that is the elementwise lift when a list element then decodes).
        // A closed heterogeneous list binds its runtime element marker, not
        // an unconstrained wildcard edge. Bare wildcards still never capture.
        const element =
          fromType.kind === "list" && fromType.element.kind === "wildcard"
            ? { kind: "concrete" as const, name: "*" }
            : fromType.element;
        unify(
          element,
          (toType as TypeExpr & { kind: "list" | "asset" | "stream" }).element,
          from,
          to,
          source,
          allowCoercion,
          fromVariableKeys,
        );
        return;
      }
      // Both closed: exact canonical-id overlap, handled below.
    } else if (
      fromType.kind === "list" ||
      fromType.kind === "asset" ||
      fromType.kind === "stream" ||
      toType.kind === "list" ||
      toType.kind === "asset" ||
      toType.kind === "stream"
    ) {
      // Open structured side against a concrete/union side (closed
      // structures fell through the gate only when the other side has
      // matching atoms too): peel by parsing the atom side's parametric ids
      // and unify elements. Mixed constructors never meet here - the
      // cardinality gate already resolved list-vs-asset edges.
      const structuredIsFrom =
        fromType.kind === "list" ||
        fromType.kind === "asset" ||
        fromType.kind === "stream";
      const structured = (structuredIsFrom ? fromType : toType) as TypeExpr & {
        kind: "list" | "asset" | "stream";
      };
      const other = structuredIsFrom ? toType : fromType;
      if (
        atomNamesOf(structured) === undefined ||
        (typeAcceptance !== undefined && hasVariable(structured))
      ) {
        const parse =
          structured.kind === "list"
            ? parseListTypeId
            : structured.kind === "asset"
              ? parseAssetTypeId
              : parseStreamTypeId;
        const elems = (atomNamesOf(other) ?? [])
          .map(parse)
          .filter((n): n is string => n !== undefined);
        if (elems.length === 0) {
          // An open ASSET producer can still feed a concrete input through
          // the one decode step (asset<V> -> V): bind the element against
          // the input's atoms instead of reporting a mismatch. The step is
          // spent - the recursion is non-coercing, so asset<asset<V>> never
          // chains through.
          if (
            allowCoercion &&
            structuredIsFrom &&
            structured.kind === "asset"
          ) {
            unify(
              structured.element,
              toType,
              from,
              to,
              source,
              false,
              fromVariableKeys,
            );
            return;
          }
          // Mixed-cardinality union with no matching members left: mismatch.
          setVerdict(source, "mismatch");
          diagnostics.push(
            problem(
              "warning",
              "solve.linkMismatch",
              to,
              "input",
              needsButSends(
                to,
                producer,
                origin?.toType ?? toType,
                origin?.fromType ?? fromType,
              ),
              {
                accessibleDescription: typeDescription(
                  origin?.toType ?? toType,
                  origin?.fromType ?? fromType,
                ),
                anchor:
                  source.kind === "link"
                    ? { link: source.id, port: to }
                    : { port: to },
                data: { sourceNode: from.node, sourcePort: from.port },
              },
            ),
          );
          return;
        }
        const elemExpr: TypeExpr =
          elems.length === 1
            ? typeExprFromTypeId(elems[0]!)
            : { kind: "union", names: elems };
        if (structuredIsFrom)
          unify(
            structured.element,
            elemExpr,
            from,
            to,
            source,
            allowCoercion,
            fromVariableKeys,
          );
        else
          unify(
            elemExpr,
            structured.element,
            from,
            to,
            source,
            allowCoercion,
            fromVariableKeys,
          );
        return;
      }
    }

    // Atom-vs-atom: per-edge overlap; unions never collapse. Closed lists
    // and assets compare here by exact canonical id, plus the one asset
    // coercion step (decode asset<T> -> T and kin) counts as overlap.
    const a = atomNamesOf(fromType);
    const b = atomNamesOf(toType);
    if (
      a === undefined ||
      b === undefined ||
      a.some((n) => b.includes(n)) ||
      (allowCoercion && assetCoercible(fromType, toType))
    ) {
      setVerdict(source, "ok");
      return;
    }
    setVerdict(source, "mismatch");
    diagnostics.push(
      problem(
        "warning",
        "solve.linkMismatch",
        to,
        "input",
        sameNameRefusal(
          origin?.toType ?? toType,
          origin?.fromType ?? fromType,
        ) ??
          needsButSends(
            to,
            producer,
            origin?.toType ?? toType,
            origin?.fromType ?? fromType,
          ),
        {
          accessibleDescription: typeDescription(
            origin?.toType ?? toType,
            origin?.fromType ?? fromType,
          ),
          anchor:
            source.kind === "link"
              ? { link: source.id, port: to }
              : { port: to },
          data: { sourceNode: from.node, sourcePort: from.port },
        },
      ),
    );
  };

  const rawIndex = buildRerouteIndex(def);
  const rerouteIndex = {
    ...rawIndex,
    inputDriverOf: new Map(rawIndex.inputDriverOf),
    netSourceOf: new Map(rawIndex.netSourceOf),
  };
  // A media file tap selects a reader output even when the row has a driver.
  for (const [node, rows] of fileRows)
    for (const port of rows.keys()) {
      const key = portRefKey({ node, port: asPortId(port) });
      rerouteIndex.inputDriverOf.delete(key);
      rerouteIndex.netSourceOf.delete(key);
    }
  for (const link of Object.values(def.links) as LinkData[]) {
    if (!isPortEndpoint(link.to)) continue; // structural feed into a reroute
    // Undriven and cyclic chains constrain nothing.
    const traces = [...traceEndpointAll(def, link.from, rerouteIndex)];
    if (traces.length > 1) branchingLinks.add(link.id);
    for (const trace of traces) {
      if (trace.kind === "output") {
        constrain(trace.ref, link.to, { kind: "link", id: link.id });
      } else if (trace.kind === "tapValue") {
        constrain(
          { node: trace.node, port: trace.input },
          link.to,
          { kind: "link", id: link.id },
          "input",
        );
      }
    }
  }
  for (const net of Object.values(def.nets)) {
    net.sinks.forEach((sink, i) => {
      constrain(net.source, sink, { kind: "net", id: net.id, sinkIndex: i });
    });
  }
  // Undriven sinks of a shared input accept the same future value. Sinks
  // with an effective driver already participate through that real edge.
  const projections = [...(options.projectedInputs ?? [])];
  const fans = new Map<string, number>();
  for (const item of boundaryItems(def.boundary, "inputs")) {
    if (item.binds.kind !== "port" || !item.alsoBinds?.length) continue;
    const variableSource = Symbol(item.id);
    for (const binding of [item.binds, ...item.alsoBinds]) {
      if (
        binding.kind !== "port" ||
        connectivityOf(binding.node).isInputConnected(binding.port)
      )
        continue;
      const to = { node: binding.node, port: asPortId(binding.port) };
      if (typeAt(to, "input") === undefined) continue;
      fans.set(item.id, projections.length);
      projections.push({
        to,
        type: { kind: "variable", templateId: item.id },
        variableSource,
      });
    }
  }
  const projectedVariablesBySource = new Map<symbol, Map<string, VarKey>>();
  const projectedVariablesByIndex = new Map<number, Map<string, VarKey>>();
  for (const [index, projected] of projections.entries()) {
    if (retainInactiveInput(projected.type, projected.to)) continue;
    const toType = admittedTypeAt(
      projected.type,
      projected.to,
      typeAt(projected.to, "input"),
    );
    if (toType === undefined) {
      if (portTypes.has(projected.to.node)) {
        diagnostics.push(
          problem(
            dormantInputs.get(projected.to.node)?.(projected.to.port)
              ? "warning"
              : "error",
            "solve.portMissing",
            projected.to,
            "input",
            names`It no longer has ${rowName(projected.to, "input", projected.to.port)}. A wire is still connected to it.`,
            {
              anchor: { port: projected.to },
            },
          ),
        );
      }
      continue;
    }
    const externalRef: PortRef = {
      node: projected.to.node,
      port: projected.to.port,
    };
    let projectedVariableKeys: Map<string, VarKey>;
    if (projected.variableSource === undefined) {
      projectedVariableKeys = new Map();
    } else {
      projectedVariableKeys =
        projectedVariablesBySource.get(projected.variableSource) ?? new Map();
      projectedVariablesBySource.set(
        projected.variableSource,
        projectedVariableKeys,
      );
    }
    projectedVariablesByIndex.set(index, projectedVariableKeys);
    for (const variable of nestedVariablesOf(projected.type)) {
      let key = projectedVariableKeys.get(variable.templateId);
      if (key === undefined) {
        key = Symbol(`projected-input:${index}:${variable.templateId}`);
        projectedVariableKeys.set(variable.templateId, key);
      }
      vars.ensure(key, variable, {
        kind: "projected",
        to: projected.to,
        templateId: variable.templateId,
      });
    }
    const source: EdgeSource = {
      kind: "projectedInput",
      index,
      to: projected.to,
      ...(projected.label === undefined ? {} : { label: projected.label }),
    };
    rememberEdge({
      from: externalRef,
      to: projected.to,
      fromType: projected.type,
      toType,
      fromSide: "input",
      source,
    });
    unify(
      projected.type,
      toType,
      externalRef,
      projected.to,
      source,
      true,
      projectedVariableKeys,
    );
  }

  // Products and generic outputs depend on upstream bindings, not edge order.
  // Each pass propagates at least one closed type along the dependency chain.
  for (let pass = 0; pass <= dependentEdges.length; pass++) {
    let changed = false;
    for (const edge of dependentEdges) {
      let resolved = substitute(edge.fromType, edge.from.node);
      const atoms = atomNamesOf(resolved);
      if (atoms === undefined) continue;
      if (typeAcceptance !== undefined && hasVariable(resolved)) {
        resolved =
          atoms.length === 1
            ? typeExprFromTypeId(atoms[0]!)
            : { kind: "union", names: atoms };
      }
      const signature = JSON.stringify(resolved);
      if (edge.signature === signature) continue;
      edge.signature = signature;
      changed = true;
      unify(
        resolved,
        admittedTypeAt(resolved, edge.to, edge.toType)!,
        edge.from,
        edge.to,
        edge.source,
      );
    }
    if (!changed) break;
  }
  // Unfed generic sources can still infer a display type from their consumers.
  for (const edge of dependentEdges) {
    if (typeAcceptance !== undefined && edge.fromType.kind === "variable") {
      const key = varKeyOf(edge.from.node, edge.fromType.templateId);
      const domain = atomNamesOf(substitute(edge.fromType, edge.from.node));
      if (
        domain !== undefined &&
        vars.resolutionOf(key).kind === "unconstrained"
      ) {
        const sink = substitute(edge.toType, edge.to.node);
        const allowed = domain.filter(
          (name) =>
            catalogTypesCompatible(
              typeExprFromTypeId(name),
              sink,
              typeAcceptance,
            ) !== false,
        );
        if (allowed.length < domain.length)
          outward.push({ key, atoms: allowed, type: edge.fromType });
      }
    }
    if (
      typeAcceptance !== undefined &&
      edge.signature === undefined &&
      hasVariable(edge.fromType)
    )
      unify(edge.fromType, edge.toType, edge.from, edge.to, edge.source);
  }
  // Keep a known producer's type even if its consumer decodes it (for
  // example asset<IMAGE> into IMAGE). Only unresolved variables need the
  // outward constraint. Snapshot them before applying any consumer so two
  // consumers constrain the same variable independently of edge order.
  for (const pin of options.boundaryTypes ?? []) {
    constrainBoundary(
      pin.node,
      typeAt({ node: pin.node, port: asPortId(pin.port) }, pin.side),
      pin.type,
    );
  }
  for (const { key, atoms, type } of outward)
    vars.constrain(key, atoms, undefined, type);
  for (const [node, ports] of portTypes) {
    for (const [port, type] of ports.outputs) {
      const resolved = substitute(type, node);
      if (
        resolved.kind !== "tuple_element" ||
        resolved.element === undefined ||
        atomNamesOf(resolved.element) === undefined
      )
        continue;
      const ref = { node, port: asPortId(port) };
      const message =
        resolved.element.kind === "tuple" && typeof resolved.index === "number"
          ? `Position ${resolved.index} was chosen, but the group has ${resolved.element.elements.length} values.`
          : names`${rowName(ref, "output")} needs a group and a fixed position in it.`;
      diagnostics.push(
        problem("error", "solve.tupleProjection", ref, "output", message),
      );
    }
  }

  // -- 3. Nodes whose own inputs bring types no one type matches: errors,
  // because the engine refuses the run. A Switch counts only when its pick is
  // a run-time value; a stored or known pick is lowered away before
  // validation, and the branches it leaves out never reach the engine.
  const runtimePick = (node: NodeId): boolean => {
    const selector = selectors.get(node)!;
    const producers = [
      ...(Object.values(def.links) as LinkData[])
        .filter(
          (link) =>
            isPortEndpoint(link.to) &&
            link.to.node === node &&
            link.to.port === selector.input,
        )
        .map((link) => [...traceEndpointAll(def, link.from, rerouteIndex)]),
      ...Object.values(def.nets)
        .filter((net) =>
          net.sinks.some(
            (sink) => sink.node === node && sink.port === selector.input,
          ),
        )
        .map((net) => [...traceEndpointAll(def, net.source, rerouteIndex)]),
    ];
    return (
      producers.length === 1 &&
      producers[0]!.length === 1 &&
      producers[0]![0]!.kind === "output" &&
      !knownOutputs
        .get(producers[0]![0]!.ref.node)
        ?.has(producers[0]![0]!.ref.port)
    );
  };
  const unbranched = feeds.filter(
    (feed) =>
      !(feed.source.kind === "link" && branchingLinks.has(feed.source.id)),
  );
  const storedPickBranch = (feed: Feed): boolean =>
    selectors.has(feed.to.node) &&
    feed.to.port.startsWith(`${selectors.get(feed.to.node)!.group}.`) &&
    !runtimePick(feed.to.node);
  const broughtBy = (
    feed: Feed,
    fed: ReadonlyMap<VarKey, ReadonlySet<string>>,
  ): ReadonlySet<string> | undefined => {
    if (feed.atoms !== undefined) return new Set(feed.atoms);
    const passed = fed.get(feed.from!);
    // A generic producer that cannot bind passes no type on.
    return passed !== undefined && passed.size > 0 ? passed : undefined;
  };
  /** The types each variable is fed through `counted`, narrowed until stable. */
  const fedTypes = (
    counted: readonly Feed[],
  ): ReadonlyMap<VarKey, ReadonlySet<string>> => {
    let fed = new Map<VarKey, ReadonlySet<string>>();
    for (let pass = 0; pass <= counted.length; pass++) {
      const next = new Map<VarKey, ReadonlySet<string>>();
      for (const feed of counted) {
        const atoms = broughtBy(feed, fed);
        if (atoms === undefined) continue;
        const prior = next.get(feed.key);
        next.set(
          feed.key,
          prior === undefined
            ? atoms
            : new Set([...atoms].filter((atom) => prior.has(atom))),
        );
      }
      const stable =
        next.size === fed.size &&
        [...next].every(([key, atoms]) => {
          const prior = fed.get(key);
          return (
            prior !== undefined &&
            prior.size === atoms.size &&
            [...atoms].every((atom) => prior.has(atom))
          );
        });
      fed = next;
      if (stable) break;
    }
    return fed;
  };
  /** Each conflicted variable once, named the way a person reads it. */
  const conflicts = (counted: readonly Feed[]) => {
    const fed = fedTypes(counted);
    return [...fed]
      .filter(([, atoms]) => atoms.size === 0)
      .map(([key]) => {
        const into = counted.filter((feed) => feed.key === key);
        const node = into[0]!.to.node;
        const brought = new Map<string, ReadonlySet<string>>();
        for (const feed of into) {
          const atoms = broughtBy(feed, fed);
          if (atoms === undefined) continue;
          const prior = brought.get(feed.to.port);
          brought.set(
            feed.to.port,
            prior === undefined
              ? atoms
              : new Set([...atoms].filter((atom) => prior.has(atom))),
          );
        }
        const order = [...(portTypes.get(node)?.inputs.keys() ?? [])];
        const labels = inputLabels.get(node);
        const distinct = [
          ...new Set([...brought.values()].flatMap((types) => [...types])),
        ];
        const sameNameMessage =
          distinct.length === 2
            ? sameNameRefusal(
                typeExprFromTypeId(distinct[0]!),
                typeExprFromTypeId(distinct[1]!),
              )
            : undefined;
        const owners = typeListOwners(distinct, resolve.typeDisplayNames);
        const ports = [...brought].sort(
          ([a], [b]) => order.indexOf(a) - order.indexOf(b),
        );
        const rows = ports.map(([port]) =>
          rowName(
            { node, port: asPortId(port) },
            "input",
            labels?.get(port) ?? port,
          ),
        );
        const message =
          sameNameMessage ??
          (distinct.every((type) =>
            typeHasProblemWords(
              typeExprFromTypeId(type),
              resolve.typeDisplayNames,
            ),
          )
            ? names`The inputs must be the same type, but ${messageParts(
                ...ports.flatMap(([, types], index) => [
                  ...(index === 0 ? [] : [" and "]),
                  rows[index]!,
                  ` is ${[...types].map((type) => `${words(typeExprFromTypeId(type))}${owners.has(type) ? ` from ${owners.get(type)}` : ""}`).join(" or ")}`,
                ]),
              )}.`
            : names`${messageParts(...rows.flatMap((row, index) => (index === 0 ? [row] : [index === rows.length - 1 ? " and " : ", ", row])))} must be the same type.`);
        return {
          key,
          node,
          into,
          accessibleDescription: distinct.join(", "),
          message,
        };
      });
  };
  const refused = new Set<VarRecord>();
  const onNode = (conflict: ReturnType<typeof conflicts>[number]) => {
    const last = conflict.into.at(-1)!;
    return {
      accessibleDescription: conflict.accessibleDescription,
      anchor: {
        port: last.to,
        ...(last.source.kind === "link" ? { link: last.source.id } : {}),
      },
      data: {
        node: conflict.node,
        edges: conflict.into.map((feed) => sourceLabel(feed.source)),
      },
    };
  };
  for (const conflict of conflicts(
    unbranched.filter((feed) => !storedPickBranch(feed)),
  )) {
    refused.add(vars.find(conflict.key));
    diagnostics.push(
      problem(
        "error",
        "solve.varConflict",
        conflict.into.at(-1)!.to,
        "input",
        conflict.message,
        onNode(conflict),
      ),
    );
  }
  // A Switch with a stored or known pick runs only the picked branch, so
  // branches of different types are a warning on the Switch, worded as the
  // error is.
  const warned = new Set<VarRecord>();
  for (const conflict of conflicts(unbranched)) {
    const root = vars.find(conflict.key);
    if (
      refused.has(root) ||
      warned.has(root) ||
      !conflict.into.some(storedPickBranch)
    )
      continue;
    warned.add(root);
    diagnostics.push(
      problem(
        "warning",
        "solve.varConflict",
        conflict.into.at(-1)!.to,
        "input",
        conflict.message,
        onNode(conflict),
      ),
    );
  }

  // -- 4. Other conflicted classes: mark every contributing edge, one warning each.
  for (const root of vars.roots()) {
    if (root.domain === undefined || root.domain.size > 0) continue;
    for (const source of root.sources) setVerdict(source, "mismatch");
    if (refused.has(root) || warned.has(root)) continue;
    const firstLink = root.sources.find(
      (s): s is Extract<EdgeSource, { kind: "link" }> => s.kind === "link",
    );
    const firstProjected = root.sources.find(
      (s): s is Extract<EdgeSource, { kind: "projectedInput" }> =>
        s.kind === "projectedInput",
    );
    const firstSlotBinding = root.slotBindings[0];
    const sources = new Set(root.sources.map(sourceKey));
    const edges = [...sources].flatMap((source) => typeEdges.get(source) ?? []);
    const ownerNode =
      root.owner.kind === "node" ? root.owner.node : root.owner.to.node;
    const incoming = edges.find((edge) => edge.to.node === ownerNode);
    const outgoing = edges.find(
      (edge) => edge.from.node === ownerNode && edge.to.node !== ownerNode,
    );
    const ref =
      firstSlotBinding?.ref ??
      incoming?.to ??
      outgoing?.from ??
      firstProjected?.to;
    const ownerPorts = declaredPortTypes.get(ownerNode);
    const declared =
      ownerPorts === undefined
        ? undefined
        : [...ownerPorts.inputs].find(([, type]) =>
            [...nestedVariablesOf(type)].some(
              (variable) =>
                vars.find(varKeyOf(ownerNode, variable.templateId)) === root,
            ),
          );
    const target = ref ?? {
      node: ownerNode,
      port: asPortId(declared?.[0] ?? ""),
    };
    const side =
      incoming !== undefined ||
      firstSlotBinding !== undefined ||
      outgoing === undefined
        ? "input"
        : "output";
    let message: string | MessageParts;
    const hasWords = (...types: readonly TypeExpr[]): boolean =>
      types.every((type) =>
        typeHasProblemWords(type, resolve.typeDisplayNames),
      );
    const fan =
      firstProjected &&
      firstProjected.index >= (options.projectedInputs?.length ?? 0)
        ? projections[firstProjected.index]?.variableSource
        : undefined;
    if (
      fan !== undefined &&
      edges.length === 2 &&
      edges.every(
        ({ source }) =>
          source.kind === "projectedInput" &&
          projections[source.index]?.variableSource === fan,
      ) &&
      !typesCompatible(edges[0]!.toType, edges[1]!.toType)
    ) {
      const sinks = edges.map(({ to, toType }) => {
        const named =
          toType.kind === "union" &&
          toType.names.find(
            (name) =>
              name.toLowerCase() === rowLabel(to, "input")?.toLowerCase(),
          );
        return words(named ? typeExprFromTypeId(named) : toType);
      });
      message = `This input feeds both ${sinks[0]} and ${sinks[1]}; no single type fits both.`;
    } else if (firstSlotBinding !== undefined) {
      const selected = specializedSlots.find(
        (slot) =>
          slot.ref.node === target.node && slot.ref.port === target.port,
      )!.selectedType;
      const origin =
        incoming === undefined
          ? undefined
          : incoming.source.kind === "projectedInput"
            ? messageParts("the outer input")
            : sourceName(incoming.from, incoming.fromSide);
      const needing =
        declared === undefined
          ? rowName(target, "input")
          : rowName({ node: ownerNode, port: asPortId(declared[0]) }, "input");
      message =
        (incoming === undefined
          ? declared === undefined
            ? undefined
            : sameNameRefusal(declared[1], selected)
          : sameNameRefusal(selected, incoming.fromType)) ??
        (incoming === undefined
          ? hasWords(selected, declared?.[1] ?? { kind: "wildcard" })
            ? names`${rowName(target, "input")} is set to ${words(selected, "name")}, but ${needing} needs ${words(declared?.[1] ?? { kind: "wildcard" }, "name")}.`
            : names`${rowName(target, "input")} is set to a type ${needing} cannot take.`
          : hasWords(selected, incoming.fromType)
            ? names`${rowName(target, "input")} is set to ${words(selected, "name")}, but ${origin!} sends ${words(incoming.fromType)}.`
            : names`${rowName(target, "input")} is set to a type ${origin!} does not send.`);
    } else if (incoming !== undefined && outgoing !== undefined) {
      message =
        sameNameRefusal(outgoing.toType, incoming.fromType) ??
        (hasWords(incoming.fromType, outgoing.toType)
          ? names`${rowName(incoming.to, "input")} receives ${words(incoming.fromType)}, but its output feeds ${rowName(outgoing.to, "input")} of ${nodeName(outgoing.to.node)}, which needs ${words(outgoing.toType)}.`
          : names`${rowName(incoming.to, "input")} receives a type that ${rowName(outgoing.to, "input")} of ${nodeName(outgoing.to.node)} cannot take.`);
    } else if (incoming !== undefined) {
      const origin =
        incoming.source.kind === "projectedInput"
          ? messageParts("the outer input")
          : sourceName(incoming.from, incoming.fromSide);
      message =
        sameNameRefusal(incoming.toType, incoming.fromType) ??
        needsButSends(target, origin, incoming.toType, incoming.fromType);
    } else {
      const needs = edges.map((edge) =>
        hasWords(edge.toType)
          ? names`${rowName(edge.to, "input")} of ${nodeName(edge.to.node)} needs ${words(edge.toType)}`
          : names`${rowName(edge.to, "input")} of ${nodeName(edge.to.node)}`,
      );
      message = hasWords(...edges.map((edge) => edge.toType))
        ? names`${rowName(target, side)} must match the connected inputs, but ${messageParts(...needs.flatMap((need, index) => (index === 0 ? [need] : [" and ", need])))}.`
        : names`${rowName(target, side)} must match ${messageParts(...needs.flatMap((need, index) => (index === 0 ? [need] : [" and ", need])))}.`;
    }
    diagnostics.push(
      problem("warning", "solve.varConflict", target, side, message, {
        accessibleDescription: typeDescription(
          ...edges.flatMap((edge) => [edge.toType, edge.fromType]),
          ...(declared === undefined ? [] : [declared[1]]),
          ...root.slotBindings.flatMap(({ ref }) =>
            specializedSlots
              .filter(
                (slot) =>
                  slot.ref.node === ref.node && slot.ref.port === ref.port,
              )
              .map((slot) => slot.selectedType),
          ),
        ),
        ...(firstLink
          ? { anchor: { link: firstLink.id } }
          : firstProjected
            ? { anchor: { port: firstProjected.to } }
            : firstSlotBinding
              ? { anchor: { port: firstSlotBinding.ref } }
              : {}),
        data: {
          edges: root.sources.map(sourceLabel),
          ...(root.slotBindings.length > 0
            ? {
                slotSelections: root.slotBindings.map(
                  ({ ref, variant }) => `${ref.node}/${ref.port}=${variant}`,
                ),
              }
            : {}),
        },
      }),
    );
  }

  // -- 5. Result surface.
  // Specialization is a persisted choice, so solving only advises when a
  // later topology/type change makes that choice stale. Reuse the exact
  // topology tracing policy used by edge checks, including all selector
  // candidates, and abstain for generic or wildcard producers.
  const isKnown = (type: TypeExpr): boolean =>
    type.kind === "concrete" ||
    type.kind === "record" ||
    type.kind === "union" ||
    ((type.kind === "list" ||
      type.kind === "asset" ||
      type.kind === "stream") &&
      isKnown(type.element));
  const reroutes = buildRerouteIndex(def);
  const checkProducer = (
    slot: (typeof specializedSlots)[number],
    from: Parameters<typeof traceEndpointAll>[1],
  ): void => {
    for (const trace of traceEndpointAll(def, from, reroutes)) {
      if (trace.kind !== "output") continue;
      const declared = typeAt(trace.ref, "output");
      if (declared === undefined) continue;
      const solved = substitute(declared, trace.ref.node);
      if (!isKnown(solved) || typesCompatible(solved, slot.selectedType))
        continue;
      if (inactiveInputs.has(JSON.stringify([slot.node, slot.ref.port])))
        continue;
      if (
        diagnostics.some(
          (diagnostic) =>
            diagnostic.severity === "error" &&
            diagnostic.anchor?.port?.node === slot.ref.node &&
            diagnostic.anchor.port.port === slot.ref.port &&
            diagnostic.data?.["sourceNode"] === trace.ref.node &&
            diagnostic.data["sourcePort"] === trace.ref.port,
        )
      )
        continue;
      diagnostics.push(
        problem(
          "warning",
          "solve.slot.staleSpecialization",
          slot.ref,
          "input",
          sameNameRefusal(slot.selectedType, solved) ??
            (typeHasProblemWords(slot.selectedType, resolve.typeDisplayNames) &&
            typeHasProblemWords(solved, resolve.typeDisplayNames)
              ? names`${rowName(slot.ref, "input")} is set to ${words(slot.selectedType, "name")}, but ${sourceName(trace.ref)} sends ${words(solved)}.`
              : names`${rowName(slot.ref, "input")} is set to a type ${sourceName(trace.ref)} does not send.`),
          {
            accessibleDescription: typeDescription(slot.selectedType, solved),
            anchor: { port: slot.ref },
            data: { sourceNode: trace.ref.node, sourcePort: trace.ref.port },
          },
        ),
      );
    }
  };
  for (const slot of specializedSlots) {
    const slotKey = slot.ref.port;
    for (const link of Object.values(def.links) as LinkData[]) {
      if (
        isPortEndpoint(link.to) &&
        link.to.node === slot.node &&
        link.to.port === slotKey
      )
        checkProducer(slot, link.from);
    }
    for (const net of Object.values(def.nets)) {
      if (
        net.sinks.some(
          (sink) => sink.node === slot.node && sink.port === slotKey,
        )
      )
        checkProducer(slot, net.source);
    }
  }

  const portTypeOf: SolveResult["portTypeOf"] = (
    node,
    side,
    port,
    namespaceVariables,
  ) => {
    const entry = portTypes.get(node);
    const declared = entry
      ? (side === "input" ? entry.inputs : entry.outputs).get(port)
      : undefined;
    return declared === undefined
      ? undefined
      : substitute(declared, node, undefined, namespaceVariables);
  };
  const incomingCardinalityOf = (
    node: NodeId,
    port: string,
    seen = new Set<string>(),
  ): "list" | "scalar" | "unknown" => {
    const key = JSON.stringify([node, port]);
    if (seen.has(key)) return "unknown";
    const next = new Set([...seen, key]);
    const projected = (options.projectedInputs ?? []).flatMap(
      (input, index) => {
        if (input.to.node !== node || input.to.port !== port) return [];
        return [
          cardinalityOf(
            substitute(input.type, node, projectedVariablesByIndex.get(index)),
          ),
        ];
      },
    );
    const arrivals = [
      ...projected,
      ...traceEndpointAll(def, { node, tap: asPortId(port) }, reroutes).flatMap(
        (trace) => {
          if (
            projected.length > 0 &&
            (trace.kind === "undriven" ||
              (trace.kind === "tapValue" &&
                trace.node === node &&
                trace.input === port))
          )
            return [];
          if (trace.kind === "output")
            return [
              cardinalityOf(
                portTypeOf(trace.ref.node, "output", trace.ref.port) ?? {
                  kind: "wildcard",
                },
              ),
            ];
          if (trace.kind === "tapValue")
            return [
              connectivityOf(trace.node).isInputConnected(trace.input)
                ? incomingCardinalityOf(trace.node, trace.input, next)
                : cardinalityOf(
                    portTypeOf(trace.node, "input", trace.input) ?? {
                      kind: "wildcard",
                    },
                  ),
            ];
          return ["unknown" as const];
        },
      ),
    ];
    return arrivals.length > 0 && arrivals.every((shape) => shape === "list")
      ? "list"
      : arrivals.length > 0 && arrivals.every((shape) => shape === "scalar")
        ? "scalar"
        : "unknown";
  };
  const isListPort = (
    node: NodeId,
    side: "input" | "output",
    port: string,
    seen = new Set<string>(),
  ): boolean => {
    const cardinality = cardinalityOf(
      portTypeOf(node, side, port) ?? { kind: "wildcard" },
    );
    if (cardinality !== "unknown") return cardinality === "list";
    if (side !== "input") return false;
    const key = JSON.stringify([node, port]);
    if (seen.has(key)) return false;
    const next = new Set([...seen, key]);
    const projected = (options.projectedInputs ?? []).filter(
      (input) => input.to.node === node && input.to.port === port,
    );
    const traces = traceEndpointAll(
      def,
      { node, tap: asPortId(port) },
      reroutes,
    );
    const arrivals = [
      ...projected.map((input) => cardinalityOf(input.type) === "list"),
      ...traces.flatMap((trace): boolean[] =>
        projected.length > 0 &&
        (trace.kind === "undriven" ||
          (trace.kind === "tapValue" &&
            trace.node === node &&
            trace.input === port))
          ? []
          : [
              trace.kind === "output"
                ? isListPort(trace.ref.node, "output", trace.ref.port, next)
                : trace.kind === "tapValue"
                  ? isListPort(trace.node, "input", trace.input, next)
                  : false,
            ],
      ),
    ];
    return arrivals.length > 0 && arrivals.every(Boolean);
  };
  const knownCount = (count: number): ListCountFact => ({
    kind: "known",
    count,
  });
  let activeCountFiles: Set<string> | undefined;
  const formulaFact = (
    node: NodeId,
    text: string,
    context: FormulaContext,
  ): { readonly value: FormulaValue; readonly asset: boolean } | undefined => {
    let asset = false;
    let unresolved = false;
    const reading = new Set<string>();
    const checked = new Set<string>();
    const evaluate = (
      text: string,
      context: FormulaContext,
    ): ReturnType<Formula["evaluate"]> => {
      const facts = new Map<string, FormulaValue>();
      return Formula.parse(text, context.scope).inspectReads({
        ...context.values,
        facts,
        onRead: (name, fact) => {
          const path = context.paths.get(name);
          const paths = path === undefined ? [] : [path];
          if (
            path !== undefined &&
            context.scope.names.get(name)?.endsWith("[]") &&
            !context.fixed?.has(name)
          ) {
            const dot = path.lastIndexOf(".");
            for (const key of context.values.groupKeys?.get(
              name.slice(0, name.lastIndexOf(".")),
            ) ?? []) {
              paths.push(`${path.slice(0, dot)}.${key}${path.slice(dot)}`);
            }
          }
          for (const path of paths) {
            const parts = path.split(".");
            for (let depth = 1; depth <= parts.length; depth++) {
              if (
                !membershipKnown(
                  node,
                  countPaths.get(node)?.[parts.slice(0, depth).join(".")],
                )
              )
                unresolved = true;
            }
          }
          if (fact === undefined || fact === "linked" || fact === "linked_type")
            return;
          if (fact === "linked_list") {
            const cardinality =
              path === undefined ||
              context.fixed?.has(name) ||
              context.unknown?.has(name)
                ? "unknown"
                : incomingCardinalityOf(node, path);
            if (cardinality !== "unknown")
              facts.set(`linked_list(${name})`, cardinality === "list");
            return;
          }
          if (fact === "selected_variant") {
            unresolved = true;
            return;
          }
          if (fact === "list_count") {
            const count =
              path === undefined ||
              context.fixed?.has(name) ||
              context.unknown?.has(name) ||
              !isListPort(node, "input", path)
                ? undefined
                : countOf(node, "input", path);
            if (count?.kind === "known")
              facts.set(`list_count(${name})`, BigInt(count.count));
            else unresolved = true;
            return;
          }
          asset = true;
          if (fact !== "filename" && fact !== "kind") {
            const digest = context.fileFactDigests?.get(name);
            if (digest !== undefined) activeCountFiles?.add(digest);
          }
          const key = `${fact}(${name})`;
          const value = context.values.facts?.get(key);
          if (value === undefined) unresolved = true;
          else facts.set(key, value);
        },
        read: (name, availability) => {
          const path = context.paths.get(name);
          const input =
            path === undefined ? undefined : countInputs.get(node)?.get(path);
          const inputs = context.fixed?.has(name)
            ? []
            : input !== undefined
              ? [input]
              : context.scope.names.get(name)?.endsWith("[]")
                ? [...(countInputs.get(node)?.values() ?? [])].filter(
                    (candidate) =>
                      candidate.ancestry?.some(
                        (ancestor) =>
                          path?.startsWith(`${ancestor.construct}.`) &&
                          candidate.address.port ===
                            `${ancestor.construct}.${ancestor.member}${path.slice(ancestor.construct.length)}`,
                      ),
                  )
                : [];
          let pending = false;
          for (const input of inputs) {
            if (
              input.automatic === undefined ||
              checked.has(input.address.port)
            )
              continue;
            // Defaults and held lookup answers cannot establish a workflow count.
            const automatic = input.spec.automatic;
            const address = input.address.port;
            if (
              reading.has(address) ||
              automatic === undefined ||
              !("formula" in automatic) ||
              input.automaticContext === undefined
            ) {
              unresolved = true;
              pending = true;
              continue;
            }
            reading.add(address);
            const result = evaluate(automatic.formula, input.automaticContext);
            reading.delete(address);
            if (
              input.automatic.state !== "worked-out" ||
              result.kind !== "value"
            ) {
              unresolved = true;
              pending = true;
              continue;
            }
            checked.add(address);
          }
          if (pending) return UNKNOWN;
          const value =
            context.values.read === undefined
              ? context.values.values?.get(name)
              : context.values.read(name, availability);
          if (value === undefined || value === UNKNOWN) unresolved = true;
          return value;
        },
      });
    };
    try {
      const result = evaluate(text, context);
      return unresolved || result.kind !== "value"
        ? undefined
        : { value: result.value, asset };
    } catch (error) {
      if (error instanceof FormulaRefused) return undefined;
      throw error;
    }
  };
  const formulaCount = (
    node: NodeId,
    text: string,
    context: FormulaContext,
  ): ListCountFact | undefined => {
    const result = formulaFact(node, text, context);
    if (
      result === undefined ||
      (typeof result.value !== "bigint" && typeof result.value !== "number")
    )
      return undefined;
    const count = Number(result.value);
    if (!Number.isSafeInteger(count) || count < 0) return undefined;
    return result.asset
      ? { kind: "estimate", count, sources: ["asset"] }
      : knownCount(count);
  };
  const checkingConditions = new Set<
    NonNullable<ElaboratedOutput["countConditions"]>[number]
  >();
  const membershipKnown = (
    node: NodeId,
    conditions: ElaboratedOutput["countConditions"],
  ): boolean =>
    (conditions ?? []).every((condition) => {
      if (checkingConditions.has(condition)) return false;
      checkingConditions.add(condition);
      try {
        const result = formulaFact(node, condition.formula, condition.context);
        return (
          result?.asset === false &&
          (condition.value === undefined || result.value === condition.value)
        );
      } finally {
        checkingConditions.delete(condition);
      }
    });
  const counts = new Map<string, ListCountFact | undefined>();
  const countFiles = new Map<string, Set<string>>();
  const countEstimateReads = new Map<string, { read: boolean }>();
  let activeCountEstimateRead: { read: boolean } | undefined;
  const projectedCounts = new Map<string, (ListCountFact | undefined)[]>();
  for (const input of options.projectedInputs ?? []) {
    const key = JSON.stringify([input.to.node, input.to.port]);
    const arrivals = projectedCounts.get(key) ?? [];
    arrivals.push(
      input.itemCount === undefined
        ? input.itemCountEstimate
        : knownCount(input.itemCount),
    );
    projectedCounts.set(key, arrivals);
  }
  const reading = new Set<string>();
  let cycleVersion = 0;
  const countOf = (
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): ListCountFact | undefined => {
    const key = JSON.stringify([node, side, port]);
    if (reading.has(key)) {
      cycleVersion += 1;
      return undefined;
    }
    const parentFiles = activeCountFiles;
    const parentEstimateRead = activeCountEstimateRead;
    let fact = counts.get(key);
    if (!counts.has(key)) {
      reading.add(key);
      activeCountFiles = new Set();
      countFiles.set(key, activeCountFiles);
      activeCountEstimateRead = { read: false };
      countEstimateReads.set(key, activeCountEstimateRead);
      const started = cycleVersion;
      try {
        fact = readCount(node, side, port);
        // A back edge can hide files found later by an ancestor. Revisit
        // that traversal instead of caching its incomplete dependencies.
        if (started === cycleVersion) counts.set(key, fact);
      } finally {
        activeCountFiles = parentFiles;
        activeCountEstimateRead = parentEstimateRead;
        reading.delete(key);
      }
    }
    for (const digest of countFiles.get(key) ?? []) parentFiles?.add(digest);
    if (countEstimateReads.get(key)?.read && parentEstimateRead !== undefined)
      parentEstimateRead.read = true;
    return fact;
  };
  const readCount = (
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): ListCountFact | undefined => {
    const data = def.nodes[node];
    if (
      data === undefined ||
      (data.mode !== undefined && data.mode !== "active")
    )
      return undefined;
    if (side === "input") {
      if (inactiveInputs.has(JSON.stringify([node, port]))) return undefined;
      const input = countInputs.get(node)?.get(port);
      if (input === undefined || !membershipKnown(node, input.countConditions))
        return undefined;
      const projected = projectedCounts.get(JSON.stringify([node, port])) ?? [];
      for (const input of options.projectedInputs ?? []) {
        if (input.to.node === node && input.to.port === port) {
          for (const digest of input.countFiles ?? [])
            activeCountFiles?.add(digest);
          if (
            (input.countEstimateRead ||
              input.itemCountEstimate !== undefined) &&
            activeCountEstimateRead !== undefined
          )
            activeCountEstimateRead.read = true;
        }
      }
      const traces = traceEndpointAll(
        def,
        { node, tap: asPortId(port) },
        reroutes,
      );
      const results = [
        ...projected,
        ...traces.flatMap((trace): (ListCountFact | undefined)[] => {
          if (trace.kind === "output")
            return [countOf(trace.ref.node, "output", trace.ref.port)];
          if (trace.kind === "undriven" && projected.length > 0) return [];
          if (trace.kind !== "tapValue") return [undefined];
          if (trace.node !== node || trace.input !== port)
            return [countOf(trace.node, "input", trace.input)];
          // An arriving occurrence value replaces the inner widget's value,
          // even when its producer's count is not known.
          if (
            projected.length > 0 ||
            connectivityOf(node).isInputConnected(port)
          )
            return [];
          const value = Object.hasOwn(data.values, port)
            ? data.values[port]
            : (input.derivedValue ??
              (input.spec.widget === undefined
                ? input.spec.ext?.["default"]
                : effectiveWidgetDefault(input.spec.widget)));
          if (value === undefined || value === null) return [undefined];
          if (
            cardinalityOf(portTypeOf(node, side, port) ?? input.spec.type) ===
              "list" ||
            (input.spec.acceptsList && Array.isArray(value))
          )
            return [
              Array.isArray(value) ? knownCount(value.length) : undefined,
            ];
          return [knownCount(1)];
        }),
      ];
      return combineListCountFacts(results);
    }
    const item = countOutputs.get(node)?.get(port);
    const output = item?.spec;
    if (output === undefined || output.optional) return undefined;
    const type = portTypeOf(node, side, port);
    if (type === undefined) return undefined;
    const cardinality = cardinalityOf(type);
    if (cardinality === "scalar")
      return membershipKnown(node, item?.countConditions)
        ? knownCount(1)
        : undefined;
    if (cardinality !== "list") return undefined;
    for (const digest of options.outputListCountFilesOf?.(node, port) ?? [])
      activeCountFiles?.add(digest);
    if (
      options.outputListCountEstimateReadOf?.(node, port) &&
      activeCountEstimateRead !== undefined
    )
      activeCountEstimateRead.read = true;
    const heldEstimate = () => {
      const held = options.outputListCountEstimateOf?.(node, port);
      if (held !== undefined && activeCountEstimateRead !== undefined)
        activeCountEstimateRead.read = true;
      return held;
    };
    if (!membershipKnown(node, item?.countConditions)) return heldEstimate();
    // A forwarded formula's captured defaults are not this occurrence's inputs.
    if (
      subgraphDefIdOf(data.type) !== undefined &&
      options.outputListCountOf !== undefined
    ) {
      const exact = options.outputListCountOf(node, port);
      return exact === undefined ? heldEstimate() : knownCount(exact);
    }
    const source = output.listCount;
    if (typeof source === "number") return knownCount(source);
    if (source === undefined) {
      const exact = options.outputListCountOf?.(node, port);
      return exact === undefined ? heldEstimate() : knownCount(exact);
    }
    if ("formula" in source) {
      const formula =
        item?.countContext === undefined
          ? undefined
          : formulaCount(node, source.formula, item.countContext);
      const held = heldEstimate();
      return formula === undefined
        ? held
        : held === undefined
          ? formula
          : combineListCountFacts([formula, held]);
    }
    if (source.group === undefined) return countOf(node, "input", source.input);
    if (!membershipKnown(node, countPaths.get(node)?.[source.group]))
      return heldEstimate();
    const group = [...scopeRowsOf(schemas.get(node)!.body)].find(
      (row) => row.kind === "group" && row.id === source.group,
    );
    if (group?.kind !== "group") return undefined;
    let total = 0;
    const sources = new Set<"asset" | "last-run">();
    let estimated = false;
    let unknown = false;
    const members = new Set<string>();
    for (const [path, input] of countInputs.get(node) ?? []) {
      const member = input.ancestry?.find(
        (ancestor) => ancestor.construct === source.group,
      );
      if (member === undefined) continue;
      const expected = `${source.group}.${member.member}${group.value === undefined ? `.${source.input}` : ""}`;
      if (path !== expected) continue;
      members.add(member.member);
      const traces = traceEndpointAll(
        def,
        { node, tap: asPortId(path) },
        reroutes,
      );
      if (
        input.spec.optional &&
        traces.length === 1 &&
        traces[0]?.kind === "tapValue" &&
        traces[0].node === node &&
        traces[0].input === path &&
        !Object.hasOwn(data.values, path) &&
        !connectivityOf(node).isInputConnected(path) &&
        !projectedCounts.has(JSON.stringify([node, path])) &&
        input.derivedValue === undefined &&
        input.spec.widget === undefined &&
        input.spec.ext?.["default"] === undefined
      )
        continue;
      const count = countOf(node, "input", path);
      if (count === undefined) {
        unknown = true;
        continue;
      }
      total += count.count;
      if (count.kind === "estimate") {
        estimated = true;
        for (const source of count.sources) sources.add(source);
      }
      if (!Number.isSafeInteger(total)) unknown = true;
    }
    return unknown || members.size < group.minMembers
      ? undefined
      : estimated
        ? { kind: "estimate", count: total, sources: [...sources] }
        : knownCount(total);
  };
  const exactCountOf = (
    node: NodeId,
    side: "input" | "output",
    port: string,
  ): number | undefined => {
    const fact = countOf(node, side, port);
    return fact?.kind === "known" ? fact.count : undefined;
  };

  for (const node of Object.values(def.nodes)) {
    const region = node.region;
    if (
      region?.kind !== "repeat" ||
      (region.binding ?? "zip") !== "zip" ||
      (node.mode !== undefined && node.mode !== "active")
    )
      continue;
    let first: { port: string; count: number } | undefined;
    for (const port of region.elementPorts ?? []) {
      const count = isListPort(node.id, "input", port)
        ? exactCountOf(node.id, "input", port)
        : undefined;
      if (count === undefined) continue;
      if (first === undefined) first = { port, count };
      else if (count !== first.count) {
        diagnostics.push(
          problem(
            "error",
            "solve.region.unequalCounts",
            { node: node.id, port: asPortId(port) },
            "input",
            names`Side by side needs equal list lengths: ${rowName({ node: node.id, port: asPortId(first.port) }, "input")} has ${first.count} items, but ${rowName({ node: node.id, port: asPortId(port) }, "input")} has ${count}.`,
          ),
        );
        break;
      }
    }
  }

  const replacementTypes = new Map<string, TypeExpr | undefined>();
  return {
    resolutionOf: (node, templateId) =>
      vars.resolutionOf(varKeyOf(node, templateId)),
    replacementInputTypeOf: (node, port, removeProjectedBinding = false) => {
      const displaced = (to: LinkData["to"]) =>
        isPortEndpoint(to) && to.node === node && to.port === port;
      const removesBinding =
        removeProjectedBinding &&
        (options.projectedInputs?.some(({ to }) => displaced(to)) ?? false);
      const key = JSON.stringify([node, port, removesBinding]);
      if (replacementTypes.has(key)) return replacementTypes.get(key);
      const unbindsChoice =
        nodePorts
          .find((entry) => entry.node === node)
          ?.slots.some(
            (item) =>
              item.address.port === port &&
              item.origin.kind === "slot" &&
              item.origin.selected !== undefined &&
              item.origin.typeTemplateId !== undefined &&
              item.origin.variants !== undefined,
          ) ?? false;
      const declared = declaredPortTypes.get(node)?.inputs.get(port);
      // A fixed declaration cannot change when its driver is removed. Inspect
      // the declaration before selected-slot bindings substitute its variables.
      if (!unbindsChoice && declared !== undefined && !hasVariable(declared))
        return portTypeOf(node, "input", port);
      if (
        !removesBinding &&
        !unbindsChoice &&
        !Object.values(def.links).some((link) => displaced(link.to)) &&
        !Object.values(def.nets).some((net) => net.sinks.some(displaced))
      ) {
        return portTypeOf(node, "input", port);
      }
      // Replacing a driver changes constraints, not the elaborated sockets.
      // Reuse this graph's declaration indexes, with independent solve state.
      noteWork("typeSolves");
      const next = solvePreparedGraphTypes(
        {
          ...def,
          links: Object.fromEntries(
            Object.entries(def.links).filter(([, link]) => !displaced(link.to)),
          ),
          nets: Object.fromEntries(
            Object.entries(def.nets).map(([id, net]) => [
              id,
              { ...net, sinks: net.sinks.filter((sink) => !displaced(sink)) },
            ]),
          ),
        },
        resolve,
        {
          ...options,
          ...(removesBinding && options.projectedInputs !== undefined
            ? {
                projectedInputs: options.projectedInputs.filter(
                  ({ to }) => !displaced(to),
                ),
              }
            : {}),
          unboundSlot: (id, key) => id === node && key === port,
        },
        prepared,
      );
      const type = next.portTypeOf(node, "input", port);
      replacementTypes.set(key, type);
      return type;
    },
    portTypeOf,
    incomingCardinalityOf,
    inputIsInactive: (node, port) =>
      inactiveInputs.has(JSON.stringify([node, port])),
    itemCountOf: exactCountOf,
    listCountOf: (node, side, port) =>
      isListPort(node, side, port) ? exactCountOf(node, side, port) : undefined,
    listCountFactOf: (node, side, port) =>
      isListPort(node, side, port) ? countOf(node, side, port) : undefined,
    listCountFilesOf: (node, side, port) => {
      if (!isListPort(node, side, port)) return [];
      countOf(node, side, port);
      return [...(countFiles.get(JSON.stringify([node, side, port])) ?? [])];
    },
    listCountEstimateReadOf: (node, side, port) => {
      if (!isListPort(node, side, port)) return false;
      countOf(node, side, port);
      return (
        countEstimateReads.get(JSON.stringify([node, side, port]))?.read ??
        false
      );
    },
    fanTypeOf: (item, namespaceVariables) => {
      const index = fans.get(item);
      if (index === undefined) return undefined;
      const projected = projections[index]!;
      return substitute(
        projected.type,
        projected.to.node,
        projectedVariablesByIndex.get(index),
        namespaceVariables,
      );
    },
    projectedInputTypeOf: (index) => {
      const projected = options.projectedInputs?.[index];
      const variableKeys = projectedVariablesByIndex.get(index);
      return projected === undefined || variableKeys === undefined
        ? undefined
        : substitute(projected.type, projected.to.node, variableKeys);
    },
    linkVerdicts,
    netSinkVerdicts,
    // Dependent structured edges can be checked again after tuple substitution.
    diagnostics: [
      ...new Map(
        diagnostics.map((diagnostic) => [
          JSON.stringify(diagnostic),
          diagnostic,
        ]),
      ).values(),
    ],
  };
}

const sourceLabel = (s: EdgeSource): string =>
  s.kind === "link"
    ? `link '${s.id}'`
    : s.kind === "net"
      ? `net '${s.id}' sink ${s.sinkIndex}`
      : (s.label ?? `projected input ${s.index}`);

const sourceKey = (source: EdgeSource): string =>
  JSON.stringify(
    source.kind === "link"
      ? [source.kind, source.id]
      : source.kind === "net"
        ? [source.kind, source.id, source.sinkIndex]
        : [source.kind, source.index],
  );
