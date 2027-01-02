/**
 * Replacement planner: resolves a ReplacementRule against one node in a
 * document into an explicit, Json-serializable NodeReplacePlan - or
 * diagnostics.
 *
 * Split deliberately: PLANNING needs schema knowledge (target defaults, port
 * validation) and lives here as a pure function; APPLICATION is an ordinary
 * document command (`node.replace`) that takes the finished plan as params,
 * because commands are doc-level and schema-blind by contract. Ambiguous or
 * impossible ordinary mappings produce ERROR diagnostics and no plan. A
 * migration's authored universal fallback may instead choose its default and
 * archive displaced historical state. Other lossy-but-possible outcomes (a
 * connection no mapping consumes) produce warnings; the app retains those
 * in the migration notice even when applying without review.
 *
 * Ordinary static mappings do not require the SOURCE schema: they read only
 * document state, so a rule can upgrade a missing-node placeholder. When a
 * source schema is available, locally-enumerated combo values are validated
 * before case selection so a malformed selector cannot fall into a rule's
 * fallback case. Without a source schema, count-bound output-family copies
 * use the rule's unchanged count mapping and the target's canonical members.
 */

import {
  createTransactionBuilder,
  type CommandInvocation,
} from "../commands/contract.js";
import { REPLACE_COMMANDS } from "../commands/replace-commands.js";
import type { OutputJoinPlan } from "../commands/join-commands.js";
import { planReplacementJoins } from "./join-plan.js";
import { parseDinksterSchema } from "../schema/dinkster-wire.js";
import type { Diagnostic } from "../diagnostics.js";
import { canonicalJson, fnv1a64 } from "../compile/hash.js";
import { assetSourceTypeOf } from "../schema/widget-defaults.js";
import {
  parseTypedLiteralWire,
  typedLiteralWire,
} from "../compile/dinkster-graph.js";
import type {
  BoundaryBinding,
  DynamicPortState,
  GraphDef,
  Json,
  JsonObject,
  NodeData,
  WorkflowDocument,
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
import { normalizedComboOptions } from "../schema/combo-options.js";
import {
  buildGraphConnectivity,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  EMPTY_CONNECTIVITY,
  switchChoiceKey,
  valueKeyOf,
  type Connectivity,
  type ElaboratedInput,
  type ElaboratedInterface,
} from "../schema/elaborate.js";
import {
  applyUse,
  constructsOf,
  initialValuesOf,
  keyPosition,
  memberKeyAt,
  memberLimitOf,
} from "../schema/body.js";
import {
  familyInputPath,
  inputFamilyOf,
  outputFamilyOf,
  type InputFamily,
  type SourceFamily,
} from "./families.js";
import {
  canonicalTypeIdOf,
  inputsOf,
  isComboWidgetInput,
  allRowsOf,
  outputsOf,
  scopeRowsOf,
  type BodyRow,
  type ChoiceSpec,
  type GroupSpec,
  type InputSpec,
  type NodeSchema,
  type OptionRow,
  type TypeChoiceSpec,
  type TypeExpr,
} from "../schema/model.js";
import {
  expandDiscardInputs,
  expandInputFamilyMembers,
  isConcreteTypeId,
  isSameTypeMigration,
  SAVED_SOURCE_OUTPUT_TYPE_EXT_KEY,
  type InputFamilyMapping,
  type MappingSource,
  type ReplacementCase,
  type ReplacementNode,
  type ReplacementLink,
  type ReplacementPredicate,
  type ReplacementRule,
} from "./model.js";
import type { ReplacementScanItem } from "./scan.js";
import { boundaryItems } from "../format/document.js";
import type { SchemaResolver } from "../schema/derive-boundary.js";

// ---------------------------------------------------------------------------
// Plan shape (command params for node.replace - plain Json by construction)
// ---------------------------------------------------------------------------

export const REPLACEMENT_MIGRATION_ARCHIVE_EXT_KEY =
  "dinkster.replacementMigration";
export const REPLACEMENT_SIGNATURE_EXT_KEY = "dinkster.replacementSignature";

/** Copied families depend on both stored state and the complete incoming topology. */
export const replacementSourceStateHash = (
  graph: GraphDef,
  node: NodeData,
): string =>
  fnv1a64(
    canonicalJson({
      node,
      links: Object.fromEntries(
        Object.entries(graph.links).filter(
          ([, link]) => isPortEndpoint(link.to) && link.to.node === node.id,
        ),
      ),
      nets: Object.fromEntries(
        Object.entries(graph.nets).flatMap(([id, net]) => {
          const sinks = net.sinks.filter((sink) => sink.node === node.id);
          return sinks.length === 0 ? [] : [[id, { ...net, sinks }]];
        }),
      ),
    }),
  );

export interface NodeReplacePlan {
  readonly graphId: string;
  readonly nodeId: string;
  /** Joined outputs are redirected before replacing the source, in this transaction. */
  readonly outputJoins?: OutputJoinPlan;
  /** Expected CURRENT type - the staleness guard at apply time. */
  readonly from: string;
  readonly to: string;
  /** Interface reached by an exact-signature same-type migration. */
  readonly targetSignature?: string;
  readonly note?: string;
  /** Which rule case matched (for review UI/diagnostics). */
  readonly caseIndex: number;
  /** Complete explicit target values (defaults + mappings). */
  readonly values: Readonly<Record<string, Json>>;
  /** Complete target dynamic state when a rule maps choices or input families. */
  readonly dynamic?: Readonly<Record<string, DynamicPortState>>;
  /** Source node and incoming topology read by copied group mappings. */
  readonly sourceStateGuard?: string;
  /** Exact target schemas used to validate selected dynamic constructs. */
  readonly targetSchemaGuards?: ReadonlyArray<{
    readonly nodeId: string;
    readonly type: string;
    readonly schemaHash: string;
  }>;
  /** Carried controller modes keyed by TARGET input id. */
  readonly controllers?: Readonly<Record<string, string>>;
  /** Recoverable source snapshot for best-effort same-type migrations. */
  readonly migrationArchive?: JsonObject;
  /** Apply-time evidence after earlier selected migrations; not persisted. */
  readonly migrationGuard?: JsonObject;
  /** An unmatched same-type migration case that must auto-apply best effort. */
  readonly migrationFallback?: true;
  /** Links whose `to` moves to a target input id (same node). */
  readonly inputRewires: ReadonlyArray<{
    readonly link: string;
    readonly port: string;
    readonly node?: string;
    readonly fromPort?: string;
  }>;
  /** Historical per-input view choices that follow active migrated inputs. */
  readonly inputViewRewires?: ReadonlyArray<{
    readonly fromInput: string;
    readonly input: string;
  }>;
  /** Historical per-input view choices with no active destination. */
  readonly dropInputViews?: readonly string[];
  /** Links whose `from` moves to a target output or output-family member. */
  readonly outputRewires: ReadonlyArray<{
    readonly link: string;
    readonly port: string;
    readonly node?: string;
    readonly fromPort?: string;
  }>;
  /** Widget-tap sources whose target widget path or node changes. */
  readonly tapRewires?: ReadonlyArray<{
    readonly link: string;
    readonly tap: string;
    readonly fromTap?: string;
    readonly node?: string;
  }>;
  /** Widget-tap sources captured at plan time and checked for exact staleness. */
  readonly tapGuards?: ReadonlyArray<{
    readonly link: string;
    readonly tap: string;
  }>;
  /** Per-input view representations whose mapped widget path or node changes. */
  readonly viewRewires?: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly node?: string;
  }>;
  /** Connections no mapping consumes - removed explicitly (review-visible). */
  readonly dropLinks: readonly string[];
  /** Source inputs whose lost wires the case warning already explains. */
  readonly describedDiscards?: readonly string[];
  /** Net source rewires, including output-family member identity. */
  readonly netSourceRewires: ReadonlyArray<{
    readonly net: string;
    readonly port: string;
    readonly node?: string;
    readonly fromPort?: string;
  }>;
  /** Complete replacement sink arrays for nets whose sinks change. */
  readonly netSinks: ReadonlyArray<{
    readonly net: string;
    readonly sinks: readonly PortRef[];
  }>;
  /** Exact source-to-target sink edits used to compose independently planned nodes. */
  readonly netSinkEdits?: ReadonlyArray<{
    readonly net: string;
    readonly from: PortRef;
    readonly to?: PortRef;
  }>;
  /** Nets whose source this node feeds but no output mapping preserves. */
  readonly dropNets: readonly string[];
  /**
   * Subgraph boundary bindings on this node whose endpoint changes
   * (the binding follows the mapping, exactly like a link endpoint).
   * `node` is absent when the binding stays on the primary node.
   * `alsoIndex` addresses a fan-out entry in
   * `alsoBinds`; absent = the primary `binds`.
   */
  readonly boundaryRewires?: ReadonlyArray<{
    readonly item: string;
    readonly side: "input" | "output";
    /** The port the binding held when the plan was computed (stale check). */
    readonly fromPort: string;
    readonly port: string;
    readonly node?: string;
    readonly alsoIndex?: number;
  }>;
  /**
   * Every supported boundary binding on this node at plan time - including
   * identity-mapped ones that need no rewire - with the primary input
   * binding's promoted flag. The apply-time staleness guard compares this
   * against the CURRENT boundary exactly: a binding added, retargeted, or
   * (un)promoted since planning makes the plan stale, so a rewire list that
   * validated at plan time can never silently coexist with boundary state
   * the planner never saw.
   */
  readonly boundaryGuard?: ReadonlyArray<{
    readonly item: string;
    readonly side: "input" | "output";
    readonly port: string;
    readonly alsoIndex?: number;
    readonly promoted?: boolean;
  }>;
  /**
   * Helper nodes inserted by this rule/case. Presence, including an empty
   * array, marks net sink rewrites as node-owned so independently planned
   * replacements compose.
   */
  readonly createdNodes?: ReadonlyArray<{
    readonly nodeId: string;
    readonly localId: string;
    readonly type: string;
    readonly values: Readonly<Record<string, Json>>;
    readonly dynamic?: Readonly<Record<string, DynamicPortState>>;
    readonly controllers?: Readonly<Record<string, string>>;
  }>;
  /** Internal links created after the primary replacement and helper creation. */
  readonly links?: ReadonlyArray<{
    readonly from: PortRef;
    readonly to: PortRef;
  }>;
}

export interface ReplacementPlanResult {
  /** Present unless an ERROR diagnostic made the mapping impossible. */
  readonly plan?: NodeReplacePlan;
  /** Errors block apply entirely; warnings force review mode. */
  readonly diagnostics: readonly Diagnostic[];
  /** A guarded rule can decline without making an ordinary migration an error. */
  readonly decline?: {
    readonly input: string;
    readonly kind: "wired" | "controlled" | "value";
    readonly value?: Json;
  };
}

export type ReplacementSchemaResolver = ((
  type: string,
  role: "source" | "target",
) => NodeSchema | undefined) &
  Pick<SchemaResolver, "typeAcceptance" | "typeDisplayNames">;

// ---------------------------------------------------------------------------
// Predicate evaluation (document state only)
// ---------------------------------------------------------------------------

const deepEquals = (a: Json | undefined, b: Json): boolean =>
  a !== undefined && JSON.stringify(a) === JSON.stringify(b);

interface SourceState {
  readonly node: NodeData;
  /** Exposed inputs can be driven by an occurrence outside this definition. */
  readonly boundaryInputs: ReadonlySet<string>;
  readonly connectedOutputs: ReadonlySet<string>;
  /** Source input path -> link ids feeding its memberless endpoint. */
  readonly linksIn: ReadonlyMap<string, readonly string[]>;
  /** Source input path -> nets with a memberless sink on it. */
  readonly netsIn: ReadonlyMap<string, readonly string[]>;
  readonly incomingTypes: ReadonlyMap<string, readonly (string | undefined)[]>;
  /** Source output id -> link ids whose `from` leaves it (static ports only). */
  readonly linksOut: ReadonlyMap<string, readonly string[]>;
  /** Source tap id -> link ids whose `from` leaves it (static, memberless producers only). */
  readonly tapLinksOut: ReadonlyMap<string, readonly string[]>;
  /** Tap-shaped sources with extra fields or empty identity; planning refuses them. */
  readonly invalidTapLinks: readonly string[];
  /** Source output id -> nets sourced from it (static ports only). */
  readonly netsOut: ReadonlyMap<string, readonly string[]>;
  /** Top-level output-family endpoint -> outgoing link ids. */
  readonly memberLinksOut: ReadonlyMap<string, readonly string[]>;
  /** Top-level output-family endpoint -> sourced net ids. */
  readonly memberNetsOut: ReadonlyMap<string, readonly string[]>;
  /** Every link using member endpoint ancestry, including unsupported nesting. */
  readonly memberLinks: readonly string[];
  /** Nets sourced from any member output of this node. */
  readonly memberNets: readonly string[];
}

const memberOutputKey = (family: string, suffix: string): string =>
  JSON.stringify([family, suffix]);
/**
 * The member a flattened output id names, `<group>.<key>`; a deeper id is a
 * row of a member of records, which output families do not map.
 */
const flatMemberOutput = (
  port: string,
): { family: string; suffix: string } | "nested" | undefined => {
  const parts = port.split(".");
  return parts.length === 1
    ? undefined
    : parts.length === 2
      ? { family: parts[0]!, suffix: parts[1]! }
      : "nested";
};
const memberOutputAddress = (
  key: string,
): { family: string; suffix: string } => {
  const [family, suffix] = JSON.parse(key) as [string, string];
  return { family, suffix };
};

export const sourceStateOf = (
  def: GraphDef,
  node: NodeData,
  mappedOutputs?: ReadonlySet<string>,
): SourceState => {
  const boundaryInputs = new Set(
    (boundaryItems(def.boundary, "inputs") ?? [])
      .flatMap((item) => [item.binds, ...(item.alsoBinds ?? [])])
      .flatMap((binding) =>
        binding.kind === "port" && binding.node === node.id
          ? [binding.port]
          : [],
      ),
  );
  const connectedOutputs = new Set<string>(
    (boundaryItems(def.boundary, "outputs") ?? []).flatMap((item) =>
      item.binds.kind === "port" && item.binds.node === node.id
        ? [item.binds.port]
        : [],
    ),
  );
  const linksIn = new Map<string, string[]>();
  const linksOut = new Map<string, string[]>();
  const tapLinksOut = new Map<string, string[]>();
  const invalidTapLinks: string[] = [];
  const netsIn = new Map<string, string[]>();
  const incomingTypes = new Map<string, (string | undefined)[]>();
  const netsOut = new Map<string, string[]>();
  const memberLinksOut = new Map<string, string[]>();
  const memberNetsOut = new Map<string, string[]>();
  const memberLinks: string[] = [];
  const memberNets: string[] = [];
  const push = <T>(m: Map<string, T[]>, key: string, id: T): void => {
    const list = m.get(key);
    if (list) list.push(id);
    else m.set(key, [id]);
  };
  for (const link of Object.values(def.links)) {
    if (isPortEndpoint(link.to) && link.to.node === node.id) {
      push(linksIn, link.to.port, link.id);
      const type = link.ext?.[SAVED_SOURCE_OUTPUT_TYPE_EXT_KEY];
      push(
        incomingTypes,
        link.to.port,
        isConcreteTypeId(type) ? type : undefined,
      );
    }
    if (isPortEndpoint(link.from) && link.from.node === node.id) {
      connectedOutputs.add(link.from.port);
      const flat = mappedOutputs?.has(link.from.port)
        ? undefined
        : flatMemberOutput(link.from.port);
      if (flat !== undefined) {
        memberLinks.push(link.id);
        if (flat !== "nested")
          push(
            memberLinksOut,
            memberOutputKey(flat.family, flat.suffix),
            link.id,
          );
      } else push(linksOut, link.from.port, link.id);
    }
    if (isWidgetTapRef(link.from) && link.from.node === node.id) {
      if (isExactWidgetTapRef(link.from))
        push(tapLinksOut, link.from.tap, link.id);
      else invalidTapLinks.push(link.id);
    }
  }
  for (const net of Object.values(def.nets)) {
    if (net.source.node === node.id) {
      if (net.sinks.length > 0) connectedOutputs.add(net.source.port);
      const flat = mappedOutputs?.has(net.source.port)
        ? undefined
        : flatMemberOutput(net.source.port);
      if (flat !== undefined) {
        memberNets.push(net.id);
        if (flat !== "nested")
          push(
            memberNetsOut,
            memberOutputKey(flat.family, flat.suffix),
            net.id,
          );
      } else push(netsOut, net.source.port, net.id);
    }
    for (const sink of net.sinks) {
      if (sink.node !== node.id) continue;
      push(netsIn, sink.port, net.id);
      const type = net.ext?.[SAVED_SOURCE_OUTPUT_TYPE_EXT_KEY];
      push(incomingTypes, sink.port, isConcreteTypeId(type) ? type : undefined);
    }
  }
  return {
    node,
    boundaryInputs,
    connectedOutputs,
    linksIn,
    netsIn,
    incomingTypes,
    linksOut,
    tapLinksOut,
    invalidTapLinks,
    netsOut,
    memberLinksOut,
    memberNetsOut,
    memberLinks,
    memberNets,
  };
};

const isConnected = (s: SourceState, input: string): boolean =>
  s.boundaryInputs.has(input) ||
  (s.linksIn.get(input)?.length ?? 0) > 0 ||
  (s.netsIn.get(input)?.length ?? 0) > 0;

const storedSourceValue = (s: SourceState, input: string): Json | undefined => {
  const value = s.node.values[input];
  return value === undefined ? s.node.dynamic?.[input]?.selected : value;
};

export const evaluatePredicate = (
  p: ReplacementPredicate,
  s: SourceState,
): boolean => {
  switch (p.kind) {
    case "always":
      return true;
    case "inputConnected":
      return isConnected(s, p.input);
    case "inputControlled":
      return Object.hasOwn(s.node.controllers ?? {}, p.input);
    case "inputTypeNotIn": {
      const types = s.incomingTypes.get(p.input);
      return (
        !s.boundaryInputs.has(p.input) &&
        types?.length === 1 &&
        types[0] !== undefined &&
        !p.types.includes(types[0])
      );
    }
    case "outputConnected":
      return s.connectedOutputs.has(p.output);
    case "valuePresent":
      return storedSourceValue(s, p.input) !== undefined;
    case "valueEquals":
      // TypeChoice selects a case by variant; mappings still copy its value.
      return deepEquals(
        s.node.dynamic?.[p.input]?.selected ?? storedSourceValue(s, p.input),
        p.value,
      );
    case "indexedInputUnconnected": {
      const raw = storedSourceValue(s, p.countInput);
      const count = raw === undefined ? p.defaultCount : raw;
      if (
        typeof count !== "number" ||
        !Number.isInteger(count) ||
        count < p.first ||
        count > p.max
      )
        return false;
      for (let index = p.first; index <= count; index++) {
        if (!isConnected(s, `${p.prefix}${index}`)) return true;
      }
      return false;
    }
    case "not":
      return !evaluatePredicate(p.of, s);
    case "all":
      return p.of.every((x) => evaluatePredicate(x, s));
    case "any":
      return p.of.some((x) => evaluatePredicate(x, s));
  }
};

const comparedPredicateInputs = (
  predicate: ReplacementPredicate,
): readonly string[] => {
  switch (predicate.kind) {
    case "valueEquals":
      return [predicate.input];
    case "indexedInputUnconnected":
      return [predicate.countInput];
    case "not":
      return comparedPredicateInputs(predicate.of);
    case "all":
    case "any":
      return predicate.of.flatMap(comparedPredicateInputs);
    // Presence checks inspect document shape, not runtime selector values.
    case "valuePresent":
    case "always":
    case "inputConnected":
    case "inputControlled":
    case "inputTypeNotIn":
    case "outputConnected":
      return [];
  }
};

/** The failed guard's current source state, shared by import planning and Problems. */
function replacementCaseDecline(
  rule: ReplacementRule,
  state: SourceState,
): ReplacementPlanResult["decline"] {
  if (
    rule.cases.some(
      (candidate) =>
        candidate.when === undefined ||
        evaluatePredicate(candidate.when, state),
    )
  )
    return undefined;
  const failedInputs = (
    predicate: ReplacementPredicate,
    expected = true,
  ): readonly string[] => {
    if (evaluatePredicate(predicate, state) === expected) return [];
    switch (predicate.kind) {
      case "not":
        return failedInputs(predicate.of, !expected);
      case "all":
      case "any":
        return predicate.of.flatMap((part) => failedInputs(part, expected));
      case "valueEquals":
      case "valuePresent":
      case "inputConnected":
      case "inputControlled":
      case "inputTypeNotIn":
        return [predicate.input];
      case "indexedInputUnconnected":
        return [predicate.countInput];
      default:
        return [];
    }
  };
  const input = rule.cases.flatMap((candidate) =>
    candidate.when === undefined ? [] : failedInputs(candidate.when),
  )[0];
  if (input === undefined) return undefined;
  const value = storedSourceValue(state, input);
  return {
    input,
    kind: isConnected(state, input)
      ? "wired"
      : Object.hasOwn(state.node.controllers ?? {}, input)
        ? "controlled"
        : "value",
    ...(value === undefined ? {} : { value }),
  };
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

const diag = (
  severity: "error" | "warning" | "info",
  code: string,
  message: string,
): Diagnostic => ({
  severity,
  origin: "command",
  code,
  message,
});

/**
 * The member keys of a group in a stored node: its stored members, then the
 * keys its stored values and wire ends name under `<group>.`. A historical
 * node may evidence members only by values. With `singleLeaf`, only ids one
 * level below the group count (a group of values).
 */
function memberKeysEvidenced(
  family: string,
  explicitMembers: readonly string[],
  valueKeys: readonly string[],
  inputPorts: readonly string[],
  singleLeaf = false,
): readonly string[] {
  const result: string[] = [];
  const add = (member: string): void => {
    if (member !== "" && !result.includes(member)) result.push(member);
  };
  for (const member of explicitMembers) add(member);
  const prefix = `${family}.`;
  for (const key of [...valueKeys, ...inputPorts]) {
    if (!key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    if (!singleLeaf || !suffix.includes(".")) add(suffix.split(".", 1)[0]!);
  }
  return result;
}

/** Every stored choice and variant key names an option or variant of the construct at its path. */
const sourceDynamicSelectionProblem = (
  schema: NodeSchema,
  node: Pick<NodeData, "values" | "dynamic">,
): string | undefined => {
  const census = elaborateInterface(schema, node, EMPTY_CONNECTIVITY, {
    promoteGhosts: false,
    includeDormant: true,
  });
  // A shared choice is censused once per option that uses it, each place
  // offering its own `only` subset; a key any place offers is declared.
  const declared = new Map<string, readonly string[]>();
  const declare = (construct: string, keys: readonly string[]): void => {
    declared.set(construct, [
      ...new Set([...(declared.get(construct) ?? []), ...keys]),
    ]);
  };
  for (const input of elabInputsOf(census)) {
    if (input.origin.kind === "selector" && input.spec.widget !== undefined) {
      // On/off choices render as switches without combo options.
      const switchKeys =
        typeof input.derivedValue === "boolean"
          ? [switchChoiceKey(false), switchChoiceKey(true)]
          : undefined;
      declare(
        input.origin.construct,
        switchKeys ??
          normalizedComboOptions(input.spec.widget).map((option) =>
            String(option.value),
          ),
      );
    } else if (
      input.origin.kind === "slot" &&
      input.origin.variants !== undefined
    ) {
      declare(
        input.origin.construct,
        input.origin.variants.map((variant) => variant.key),
      );
    }
  }
  for (const [path, stored] of Object.entries(node.dynamic ?? {})) {
    if (
      stored.selected !== undefined &&
      !declared.get(path)?.includes(stored.selected)
    ) {
      return `${schema.type}.${path}: stored dynamic choice '${stored.selected}' is not declared`;
    }
  }
  return undefined;
};

/** A plain input or output of the node's top scope. */
const staticTargetInput = (schema: NodeSchema, id: string) =>
  inputsOf(schema).find((i) => i.id === id);
const staticTargetOutput = (schema: NodeSchema, id: string) =>
  outputsOf(schema).find((o) => o.id === id);

const familyMembersAreAdmitted = (
  family: InputFamily,
  members: readonly string[],
): boolean =>
  (family.group.optionalAfterMinimum === true ||
    members.length >= family.group.minMembers) &&
  members.length <= memberLimitOf(family.group) &&
  new Set(members).size === members.length &&
  members.every(
    (member) => keyPosition(family.group.keys, member) !== undefined,
  );

/** Member state for a group: its keys, and the next number a numbered group hands out. */
const familyDynamicState = (
  group: GroupSpec,
  members: readonly string[],
  source?: DynamicPortState,
): DynamicPortState => {
  const positions =
    group.keys.kind === "numbered"
      ? members
          .map((member) => keyPosition(group.keys, member))
          .filter((position): position is number => position !== undefined)
      : [];
  const seq = Math.max(
    source?.seq ?? 0,
    ...positions.map((position) => position + 1),
  );
  return { members, ...(seq > 0 ? { seq } : {}) };
};

/** The member keys of a top-level group, in order, as an elaboration made them; undefined with none. */
const groupMembersOf = (
  elaborated: ElaboratedInterface,
  path: string,
): readonly string[] | undefined => {
  const keys: string[] = [];
  for (const item of elaborated.items) {
    if (item.kind !== "input" && item.kind !== "output") continue;
    if (item.kept !== undefined) continue;
    const origin = item.ancestry?.find(
      (ancestor) => ancestor.construct === path,
    );
    if (origin === undefined || origin.ghost === true) continue;
    if (!keys.includes(origin.member)) keys.push(origin.member as string);
  }
  return keys.length > 0 ? keys : undefined;
};

/** The field a widget tap reads, wherever it sits: top level, in a member, under an option. */
const widgetTapInput = (
  schema: NodeSchema,
  state: Pick<NodeData, "values" | "dynamic">,
  id: string,
) => {
  const matches = elabInputsOf(
    elaborateInterface(schema, state, EMPTY_CONNECTIVITY, {
      promoteGhosts: false,
    }),
  ).filter(
    (input) =>
      input.address.port === id &&
      input.spec.widget !== undefined &&
      input.spec.forceInput !== true,
  );
  return matches.length === 1 ? matches[0] : undefined;
};

interface TargetAddress {
  readonly localId?: string;
  readonly nodeId: string;
  readonly port: string;
  readonly schema: NodeSchema;
}

interface TargetOutputAddress extends TargetAddress {
  /** An output on a member explicitly created by this case. */
  readonly member?: true;
}

/**
 * The choice or type choice whose flattened id is `path`, reached through
 * the chosen options and variants in `selected` (a choice with nothing
 * stored reads its start option) and through the stored-member paths of
 * groups of records.
 */
export const declaredChoiceAt = (
  schema: NodeSchema,
  path: string,
  selected: Readonly<Record<string, DynamicPortState>>,
): ChoiceSpec | TypeChoiceSpec | undefined => {
  const visit = (
    rows: readonly OptionRow[],
    prefix: string,
    shared?: ReadonlyMap<string, BodyRow>,
  ): ChoiceSpec | TypeChoiceSpec | undefined => {
    for (const raw of scopeRowsOf(rows)) {
      const row =
        raw.kind === "use"
          ? shared?.get(raw.id) === undefined
            ? undefined
            : applyUse(shared.get(raw.id)!, raw)
          : raw;
      if (row === undefined || row.kind === "row" || row.kind === "section")
        continue;
      const construct = prefix + row.id;
      if (row.kind === "choice") {
        if (construct === path) return row;
        if (!path.startsWith(`${construct}.`)) continue;
        const key =
          selected[construct]?.selected ?? row.default ?? row.options[0]?.key;
        const option = row.options.find((candidate) => candidate.key === key);
        const found =
          option &&
          visit(
            option.rows,
            `${construct}.`,
            new Map(
              scopeRowsOf(row.shared).flatMap((item) =>
                item.kind === "use" ||
                item.kind === "row" ||
                item.kind === "section"
                  ? []
                  : [[item.id, item as BodyRow]],
              ),
            ),
          );
        if (found !== undefined) return found;
        // A shared choice can be saved while the selected option omits it.
        // Keep it available for validating a copy, without activating its pins.
        const dormant = scopeRowsOf(row.shared).find(
          (item) => item.kind === "choice" && `${construct}.${item.id}` === path,
        );
        if (dormant?.kind === "choice") return dormant;
      } else if (row.kind === "typeChoice") {
        if (construct === path && row.variants !== undefined) return row;
        if (!path.startsWith(`${construct}.`)) continue;
        const variant = row.variants?.find(
          (candidate) => candidate.key === selected[construct]?.selected,
        );
        const found = visit(
          [...row.rows, ...(variant?.rows ?? [])],
          `${construct}.`,
        );
        if (found !== undefined) return found;
      } else if (
        row.kind === "group" &&
        row.member !== undefined &&
        path.startsWith(`${construct}.`)
      ) {
        const key = path.slice(construct.length + 1).split(".", 1)[0]!;
        if (keyPosition(row.keys, key) === undefined) continue;
        const found = visit(row.member, `${construct}.${key}.`);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  return visit(schema.body, "");
};

const dynamicStatesHaveSelection = (
  dynamic: Readonly<Record<string, DynamicPortState>>,
): boolean =>
  Object.values(dynamic).some((state) => state.selected !== undefined);

/**
 * Resolve `rule` against one node. Pure: no mutation, no randomness. The
 * result retains warnings; errors mean no plan at all. Case selection and
 * historical migration evidence always come from the supplied document.
 */
export function planReplacement(
  document: WorkflowDocument,
  graphId: string,
  nodeId: string,
  rule: ReplacementRule,
  resolve: ReplacementSchemaResolver,
  schemas: Iterable<NodeSchema> = [],
): ReplacementPlanResult {
  return planReplacementForCase(
    document,
    graphId,
    nodeId,
    ordinaryUnlessSameType(rule),
    resolve,
    undefined,
    [...schemas],
  );
}

/**
 * A rule that changes the type plans as an ordinary replacement: its
 * historical inputs only tell an importer how to read the saved source node.
 */
const ordinaryUnlessSameType = (rule: ReplacementRule): ReplacementRule => {
  if (rule.migration === undefined || isSameTypeMigration(rule)) return rule;
  const { migration: _historical, ...ordinary } = rule;
  return ordinary;
};

/** Only validated batch composition may retain a previously selected case. */
function planReplacementForCase(
  document: WorkflowDocument,
  graphId: string,
  nodeId: string,
  rule: ReplacementRule,
  resolve: ReplacementSchemaResolver,
  selectedCaseIndex?: number,
  schemas: readonly NodeSchema[] = [],
): ReplacementPlanResult {
  const def = document.graphs[graphId];
  const node = def?.nodes[nodeId];
  if (!def || !node)
    return {
      diagnostics: [
        diag(
          "error",
          "replace.node.missing",
          `replace: no node '${nodeId}' in graph '${graphId}'`,
        ),
      ],
    };
  if (node.type !== rule.from)
    return {
      diagnostics: [
        diag(
          "error",
          "replace.type.mismatch",
          `replace: node '${nodeId}' is '${node.type}', rule migrates '${rule.from}'`,
        ),
      ],
    };

  // Review can upgrade one node while its peers still have the saved interface.
  const migrated = node.ext?.[REPLACEMENT_SIGNATURE_EXT_KEY];
  const environmentSignature =
    document.environment?.nodes[node.type]?.signature;
  const signature =
    typeof migrated === "object" &&
    migrated !== null &&
    "type" in migrated &&
    migrated.type === node.type &&
    "signature" in migrated &&
    "environmentSignature" in migrated &&
    migrated["environmentSignature"] === (environmentSignature ?? null)
      ? migrated["signature"]
      : environmentSignature;
  if (rule.fromSignature !== undefined && signature !== rule.fromSignature) {
    return { diagnostics: [] };
  }
  if (
    rule.fromVersion !== undefined &&
    (node.ext?.["importer.comfyNodeType"] !== node.type ||
      node.ext?.["importer.comfyNodeVersion"] !== rule.fromVersion)
  ) {
    return { diagnostics: [] };
  }

  let state = sourceStateOf(def, node);
  const sourceSchema =
    rule.migration === undefined ? resolve(node.type, "source") : undefined;
  const migrationHistoricalInputs = new Set(
    rule.migration?.historicalInputs ?? [],
  );
  const migrationHistoricalFamilies = new Set<string>();
  for (const candidate of rule.migration === undefined ? [] : rule.cases) {
    for (const mapping of Object.values(candidate.inputFamilies ?? {})) {
      if (
        mapping.kind === "copy" &&
        mapping.memberIds === "targetPositions" &&
        mapping.sourceTemplate !== undefined &&
        migrationHistoricalInputs.has(mapping.sourceFamily)
      )
        migrationHistoricalFamilies.add(mapping.sourceFamily);
    }
  }
  for (const family of migrationHistoricalFamilies)
    migrationHistoricalInputs.delete(family);
  const migrationInvalidTapLinks = state.invalidTapLinks.filter((id) => {
    const source = def.links[id]?.from;
    return (
      source !== undefined &&
      isWidgetTapRef(source) &&
      typeof source.tap === "string" &&
      migrationHistoricalInputs.has(source.tap)
    );
  });
  const invalidTapLinks =
    rule.migration === undefined
      ? state.invalidTapLinks
      : migrationInvalidTapLinks;
  const migrationSelectorInputs = new Set<string>();
  const historicalViewInputs =
    rule.migration === undefined
      ? []
      : Object.keys(
          document.view.graphs[graphId]?.nodes[nodeId]?.views ?? {},
        ).filter((input) => migrationHistoricalInputs.has(input));
  const historicalViews =
    document.view.graphs[graphId]?.nodes[nodeId]?.views ?? {};
  const boundaryHasHistoricalInput = (
    boundaryItems(def.boundary, "inputs") ?? []
  ).some((item) =>
    [item.binds, ...(item.alsoBinds ?? [])].some(
      (binding) =>
        binding.kind !== "widgetTap" &&
        binding.node === nodeId &&
        migrationHistoricalInputs.has(binding.port),
    ),
  );
  const historicalFamilyMembers = new Map<
    InputFamilyMapping,
    readonly string[]
  >();
  for (const candidate of rule.migration === undefined ? [] : rule.cases) {
    for (const mapping of Object.values(candidate.inputFamilies ?? {})) {
      if (
        mapping.kind !== "copy" ||
        mapping.memberIds !== "targetPositions" ||
        mapping.sourceTemplate === undefined ||
        !migrationHistoricalFamilies.has(mapping.sourceFamily)
      )
        continue;
      const inputPorts = [
        ...Object.values(def.links).flatMap((link) =>
          isPortEndpoint(link.to) ? [link.to] : [],
        ),
        ...Object.values(def.nets).flatMap((net) => net.sinks),
        ...(boundaryItems(def.boundary, "inputs") ?? [])
          .flatMap((item) => [item.binds, ...(item.alsoBinds ?? [])])
          .flatMap((binding) => (binding.kind === "port" ? [binding] : [])),
      ]
        .filter((endpoint) => endpoint.node === nodeId)
        .map((endpoint) => endpoint.port as string);
      historicalFamilyMembers.set(
        mapping,
        memberKeysEvidenced(
          mapping.sourceFamily,
          node.dynamic?.[mapping.sourceFamily]?.members ?? [],
          [...Object.keys(node.values), ...Object.keys(node.controllers ?? {})],
          inputPorts,
          mapping.sourceTemplate.inputs.length === 1,
        ),
      );
    }
  }
  let migrationEvidence =
    (rule.migration !== undefined && selectedCaseIndex !== undefined) ||
    [...migrationHistoricalInputs].some(
      (input) =>
        Object.hasOwn(node.values, input) ||
        node.dynamic?.[input]?.selected !== undefined ||
        Object.hasOwn(node.controllers ?? {}, input) ||
        (state.linksIn.get(input)?.length ?? 0) > 0 ||
        (state.netsIn.get(input)?.length ?? 0) > 0 ||
        (state.tapLinksOut.get(input)?.length ?? 0) > 0,
    ) === true ||
    historicalViewInputs.length > 0 ||
    boundaryHasHistoricalInput ||
    migrationInvalidTapLinks.length > 0;
  if (
    rule.migration !== undefined &&
    !migrationEvidence &&
    ![...historicalFamilyMembers.values()].some((members) => members.length > 0)
  )
    return { diagnostics: [] };

  let sourceElaboration: ReturnType<typeof elaborateInterface> | undefined;
  if (rule.migration === undefined && sourceSchema !== undefined) {
    const dynamicProblem = sourceDynamicSelectionProblem(sourceSchema, node);
    if (dynamicProblem !== undefined) {
      return {
        diagnostics: [
          diag(
            "error",
            "replace.source.invalid",
            `replace: source '${node.type}' has invalid dynamic state: ${dynamicProblem}`,
          ),
        ],
      };
    }
    sourceElaboration = elaborateInterface(
      sourceSchema,
      node,
      buildGraphConnectivity(def)(node.id),
      { promoteGhosts: false },
    );
    const invalidElaboration = sourceElaboration.diagnostics.find(
      (diagnostic) =>
        diagnostic.code === "elab.combo.unknownOption" ||
        diagnostic.code === "elab.slot.unknownVariant" ||
        diagnostic.code === "prompt.missing_dynamic_choice" ||
        diagnostic.code === "prompt.bad_dynamic_choice",
    );
    if (invalidElaboration !== undefined) {
      return {
        diagnostics: [
          diag(
            "error",
            "replace.source.invalid",
            `replace: source '${node.type}' cannot be elaborated: ${invalidElaboration.message}`,
          ),
        ],
      };
    }
    for (const input of elabInputsOf(sourceElaboration)) {
      if (
        !isComboWidgetInput(input.spec) ||
        input.spec.widget === undefined ||
        input.spec.widget.remote !== undefined
      )
        continue;
      const stored = node.values[valueKeyOf(input)];
      if (
        stored === undefined ||
        !Array.isArray(input.spec.widget.options["options"])
      )
        continue;
      const options = normalizedComboOptions(input.spec.widget);
      if (options.some((option) => option.value === stored)) continue;
      return {
        diagnostics: [
          diag(
            "error",
            "replace.source.valueInvalid",
            `replace: source input '${input.address.port}' stores a value outside its schema choices`,
          ),
        ],
      };
    }
  }

  // First matching case wins; a guarded-only rule can leave the source unchanged.
  let matched: ReplacementCase | undefined =
    selectedCaseIndex === undefined ? undefined : rule.cases[selectedCaseIndex];
  let caseIndex = selectedCaseIndex ?? -1;
  for (
    let i = 0;
    selectedCaseIndex === undefined && i < rule.cases.length;
    i++
  ) {
    const c = rule.cases[i]!;
    if (c.when === undefined || evaluatePredicate(c.when, state)) {
      matched = c;
      caseIndex = i;
      break;
    }
  }
  if (!matched) {
    const decline = replacementCaseDecline(rule, state);
    return { diagnostics: [], ...(decline === undefined ? {} : { decline }) };
  }

  const sourceOutputSchema =
    rule.sourceBody === undefined
      ? (sourceSchema ?? resolve(node.type, "source"))
      : parseDinksterSchema(
          rule.from,
          { body: rule.sourceBody },
          { historicalInputIds: true },
        ).schema;
  const sourceOutputFamilies = [
    ...(sourceOutputSchema === undefined
      ? []
      : [...constructsOf(sourceOutputSchema, node.dynamic)].flatMap(
          ([path, row]) =>
            row.kind === "group" && row.value?.kind === "output" ? [path] : [],
        )),
    ...Object.values(matched.outputFamilies ?? {}).flatMap((mapping) =>
      mapping.kind === "copy" ? [mapping.sourceFamily] : [],
    ),
  ];
  const mappedOutputs = new Set(Object.values(matched.outputs ?? {}));
  for (const output of mappedOutputs) {
    if (
      sourceOutputFamilies.some((family) => output.startsWith(`${family}.`))
    ) {
      return {
        diagnostics: [
          diag(
            "error",
            "replace.source.dynamicPath",
            `replace: source output '${output}' is a family member; use an output family mapping`,
          ),
        ],
      };
    }
  }
  // Only the selected case can establish ordinary conditional output addresses.
  state = sourceStateOf(def, node, mappedOutputs);

  if (
    matched.discardInputRanges !== undefined ||
    matched.notices !== undefined ||
    Object.values(matched.inputFamilies ?? {}).some(
      (mapping) => mapping.kind === "indexed",
    )
  ) {
    const expandedDiscards = expandDiscardInputs(matched);
    const texts = matched.warning ? [matched.warning] : [];
    const warningInputs = [...(matched.warningInputs ?? [])];
    const seenWarningInputs = new Set(warningInputs);
    for (const notice of matched.notices ?? []) {
      if (evaluatePredicate(notice.when, state)) {
        texts.push(notice.text);
        for (const input of notice.inputs ?? []) {
          if (!seenWarningInputs.has(input)) {
            seenWarningInputs.add(input);
            warningInputs.push(input);
          }
        }
      }
    }
    const inputFamilies =
      matched.inputFamilies === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(matched.inputFamilies).map(([familyId, mapping]) => [
              familyId,
              mapping.kind === "indexed"
                ? {
                    kind: "members" as const,
                    members: expandInputFamilyMembers(mapping),
                  }
                : mapping,
            ]),
          );
    const {
      discardInputs: _discardInputs,
      discardInputRanges: _discardInputRanges,
      notices: _notices,
      warning: _warning,
      warningInputs: _warningInputs,
      inputFamilies: _inputFamilies,
      ...baseCase
    } = matched;
    matched = {
      ...baseCase,
      ...(expandedDiscards.length > 0
        ? { discardInputs: expandedDiscards }
        : {}),
      ...(texts.length > 0 ? { warning: texts.join(" ") } : {}),
      ...(warningInputs.length > 0 ? { warningInputs } : {}),
      ...(inputFamilies !== undefined ? { inputFamilies } : {}),
    };
  }

  if (matched.indexedInputs !== undefined) {
    const chain = matched.indexedInputs;
    const count = Object.hasOwn(node.values, chain.countInput)
      ? node.values[chain.countInput]
      : chain.minCount;
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < chain.minCount ||
      count > chain.maxCount ||
      (state.linksIn.get(chain.countInput)?.length ?? 0) > 0 ||
      (state.netsIn.get(chain.countInput)?.length ?? 0) > 0
    ) {
      return {
        diagnostics: [
          diag(
            "error",
            "replace.count.invalid",
            "Indexed input count must be a saved integer within its declared range",
          ),
        ],
      };
    }
    const [output, sourceOutput] = Object.entries(matched.outputs!)[0]!;
    const nodes: Record<string, ReplacementNode> = {};
    const links: ReplacementLink[] = [];
    const families: Record<string, InputFamilyMapping> = {};
    const variants: Record<string, string> = {};
    const inputs: Record<string, MappingSource> = {};
    const occupied = new Set(
      [def.nodes, def.links, def.nets, def.reroutes].flatMap(Object.keys),
    );
    let previous = "";
    for (let start = 1; start <= count; ) {
      let helper = start === 1 ? "" : `batch${start}`;
      if (helper) {
        let suffix = 1;
        while (occupied.has(`${nodeId}:${helper}`))
          helper = `batch${start}_${suffix++}`;
        occupied.add(`${nodeId}:${helper}`);
      }
      const prefix = helper ? `${helper}:` : "";
      const offset = helper ? 1 : 0;
      if (helper) {
        nodes[helper] = { type: matched.to };
        links.push({
          from: `${previous}${output}`,
          to: `${prefix}${chain.targetFamily}.${chain.memberPrefix}0`,
        });
      }
      const end = Math.min(count + 1, start + chain.capacity - offset);
      families[`${prefix}${chain.targetFamily}`] = {
        kind: "members",
        members: [
          ...(helper ? [{ suffix: `${chain.memberPrefix}0`, inputs: {} }] : []),
          ...Array.from({ length: end - start }, (_, index) => ({
            suffix: `${chain.memberPrefix}${index + offset}`,
            inputs: {
              [chain.targetMember]: {
                kind: "copy" as const,
                input: `${chain.sourcePrefix}_${start + index}`,
              },
            },
          })),
        ],
      };
      for (const [key, value] of Object.entries(matched.slotVariants ?? {}))
        variants[`${prefix}${key}`] = value;
      for (const [key, value] of Object.entries(matched.inputs ?? {}))
        inputs[`${prefix}${key}`] = value;
      previous = prefix;
      start = end;
    }
    const { indexedInputs: _, ...template } = matched;
    matched = {
      ...template,
      nodes,
      links,
      inputFamilies: families,
      slotVariants: variants,
      inputs,
      outputs: { [`${previous}${output}`]: sourceOutput },
    };
  }

  const migrationUsedFallback =
    rule.migration !== undefined &&
    (matched.when === undefined || matched.when.kind === "always");
  const primaryConstructPaths = Object.keys(matched.slotVariants ?? {}).filter(
    (path) => !path.includes(":"),
  );
  if (rule.migration !== undefined) {
    const carriesTargetState = primaryConstructPaths.some(
      (path) =>
        !migrationHistoricalInputs.has(path) &&
        (Object.keys(node.dynamic ?? {}).some(
          (key) => key === path || key.startsWith(`${path}.`),
        ) ||
          Object.keys(node.values).some((key) => key.startsWith(`${path}.`))),
    );
    if (carriesTargetState) return { diagnostics: [] };
  }

  if (matched.to.startsWith("#"))
    return {
      diagnostics: [
        diag(
          "error",
          "replace.target.subgraph",
          "replace: rules cannot target subgraph instances",
        ),
      ],
    };
  const target = resolve(matched.to, "target");
  if (!target)
    return {
      diagnostics: [
        diag(
          "error",
          "replace.target.unknown",
          `replace: target type '${matched.to}' has no schema on this engine`,
        ),
      ],
    };

  if (matched.joins !== undefined && matched.joins.length > 0) {
    const historical =
      rule.sourceBody === undefined
        ? undefined
        : parseDinksterSchema(
            rule.from,
            { body: rule.sourceBody },
            { historicalInputIds: true },
          ).schema;
    const source = historical ?? sourceSchema;
    if (source === undefined)
      return {
        diagnostics: [
          diag(
            "error",
            "replace.join.source",
            "The original node definition is needed before its wires can be joined.",
          ),
        ],
      };
    const available = [
      ...schemas,
      source,
      target,
      ...Object.values(document.graphs).flatMap((graph) =>
        Object.values(graph.nodes).flatMap((node) => {
          const schema = resolve(node.type, "target");
          return schema === undefined ? [] : [schema];
        }),
      ),
    ];
    const retained = new Set(Object.values(matched.outputs ?? {}));
    const sourceOutputs = elabOutputsOf(
      elaborateInterface(source, node, buildGraphConnectivity(def)(node.id)),
    );
    for (const mapping of Object.values(matched.outputFamilies ?? {})) {
      if (mapping.kind === "members")
        for (const member of mapping.members) retained.add(member.output);
      else
        for (const output of sourceOutputs)
          if (output.address.port.startsWith(`${mapping.sourceFamily}.`))
            retained.add(output.address.port);
    }
    const joined = planReplacementJoins(
      document,
      graphId,
      nodeId,
      source,
      matched.joins,
      available,
      Object.assign((type: string) => resolve(type, "target"), resolve),
      retained,
    );
    if (joined.plan === undefined || joined.document === undefined)
      return { diagnostics: joined.diagnostics };
    const { joins: _joins, ...replacementCase } = matched;
    const next = planReplacementForCase(
      joined.document,
      graphId,
      nodeId,
      {
        ...rule,
        cases: rule.cases.map((branch, index) =>
          index === caseIndex ? replacementCase : branch,
        ),
      },
      resolve,
      caseIndex,
      schemas,
    );
    return {
      ...next,
      diagnostics: [...joined.diagnostics, ...next.diagnostics],
      ...(next.plan === undefined
        ? {}
        : { plan: { ...next.plan, outputJoins: joined.plan } }),
    };
  }

  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  let migrationDisplacedState = false;
  if (invalidTapLinks.length > 0) {
    errors.push(
      diag(
        "error",
        rule.migration === undefined
          ? "replace.tap.invalid"
          : "replace.migration.inactiveRuntime",
        `replace: ${invalidTapLinks.length} malformed widget-tap source(s) must be removed before replacement`,
      ),
    );
  }

  const helperTargets = new Map<
    string,
    { nodeId: string; schema: NodeSchema; type: string }
  >();
  const graphHasId = (id: string): boolean =>
    def.nodes[id] !== undefined ||
    def.links[id] !== undefined ||
    def.nets[id] !== undefined ||
    def.reroutes[id] !== undefined;
  for (const [localId, helper] of Object.entries(matched.nodes ?? {})) {
    if (helper.type.startsWith("#")) {
      errors.push(
        diag(
          "error",
          "replace.target.subgraph",
          `replace: helper '${localId}' cannot target a subgraph instance`,
        ),
      );
      continue;
    }
    const schema = resolve(helper.type, "target");
    if (!schema) {
      errors.push(
        diag(
          "error",
          "replace.target.unknown",
          `replace: helper '${localId}' type '${helper.type}' has no schema on this engine`,
        ),
      );
      continue;
    }
    const helperId = `${nodeId}:${localId}`;
    if (graphHasId(helperId)) {
      errors.push(
        diag(
          "error",
          "replace.helper.collision",
          `replace: helper node id '${helperId}' collides with an existing graph id`,
        ),
      );
    }
    helperTargets.set(localId, { nodeId: helperId, schema, type: helper.type });
  }

  const targetAddress = (address: string): TargetAddress | undefined => {
    if (matched.nodes === undefined)
      return address.length > 0
        ? { nodeId, port: address, schema: target }
        : undefined;
    const parts = address.split(":");
    if (parts.length === 1 && parts[0]!.length > 0)
      return { nodeId, port: parts[0]!, schema: target };
    if (parts.length !== 2 || parts[0]!.length === 0 || parts[1]!.length === 0)
      return undefined;
    const helper = helperTargets.get(parts[0]!);
    if (!helper) return undefined;
    return {
      localId: parts[0]!,
      nodeId: helper.nodeId,
      port: parts[1]!,
      schema: helper.schema,
    };
  };

  // -- Values + input connections -------------------------------------------
  const values: Record<string, Json> = initialValuesOf(target) as Record<
    string,
    Json
  >;
  const dynamic: Record<string, DynamicPortState> = {};
  const controllers: Record<string, string> = {};
  const helperValues = new Map<string, Record<string, Json>>();
  const helperDynamic = new Map<string, Record<string, DynamicPortState>>();
  const helperControllers = new Map<string, Record<string, string>>();
  for (const [localId, helper] of helperTargets) {
    helperValues.set(localId, {
      ...(initialValuesOf(helper.schema) as Record<string, Json>),
    });
    helperDynamic.set(localId, {});
    helperControllers.set(localId, {});
  }

  const choices: { address: TargetAddress; choice: string }[] = [];
  const targetConnectedPorts = new Map<string, Set<string>>();
  const choiceTargetKey = (localId: string | undefined): string =>
    localId ?? "";
  const markTargetConnected = (address: TargetAddress): void => {
    const key = choiceTargetKey(address.localId);
    const ports = targetConnectedPorts.get(key);
    if (ports === undefined)
      targetConnectedPorts.set(key, new Set([address.port]));
    else ports.add(address.port);
  };
  const choiceAt = (
    localId: string | undefined,
    path: string,
    selected: Readonly<Record<string, DynamicPortState>>,
  ): ChoiceSpec | TypeChoiceSpec | undefined =>
    declaredChoiceAt(
      localId === undefined ? target : helperTargets.get(localId)!.schema,
      path,
      selected,
    );
  if (rule.migration !== undefined) {
    const addMigrationSelector = (input: string): void => {
      if (migrationHistoricalInputs.has(input))
        migrationSelectorInputs.add(input);
    };
    for (const candidate of rule.cases) {
      const candidateDynamic = Object.fromEntries(
        Object.entries(candidate.slotVariants ?? {})
          .filter(([path]) => !path.includes(":"))
          .map(([path, selected]) => [path, { selected }]),
      );
      if (candidate.when !== undefined) {
        for (const input of comparedPredicateInputs(candidate.when))
          addMigrationSelector(input);
      }
      for (const path of Object.keys(candidate.slotVariants ?? {})) {
        if (path.includes(":")) continue;
        if (choiceAt(undefined, path, candidateDynamic)?.kind !== "choice")
          continue;
        addMigrationSelector(path.slice(path.lastIndexOf(".") + 1));
      }
    }
    const runtimeSelector = [...migrationSelectorInputs].find(
      (input) =>
        (state.linksIn.get(input)?.length ?? 0) > 0 ||
        (state.netsIn.get(input)?.length ?? 0) > 0 ||
        Object.hasOwn(node.controllers ?? {}, input),
    );
    if (runtimeSelector !== undefined) {
      errors.push(
        diag(
          "error",
          "replace.migration.selectorRuntime",
          `replace: historical selector '${runtimeSelector}' is runtime-controlled and cannot choose target dynamic state`,
        ),
      );
    }
  }
  const addressedChoices: {
    targetPath: string;
    address: TargetAddress;
    choice: string;
  }[] = [];
  for (const [targetPath, choice] of Object.entries(
    matched.slotVariants ?? {},
  )) {
    const address = targetAddress(targetPath);
    if (address === undefined) {
      errors.push(
        diag(
          "error",
          "replace.target.address",
          `replace: dynamic target address '${targetPath}' is invalid`,
        ),
      );
      continue;
    }
    const targetDynamic =
      address.localId === undefined
        ? dynamic
        : helperDynamic.get(address.localId)!;
    targetDynamic[address.port] = {
      ...targetDynamic[address.port],
      selected: choice,
    };
    addressedChoices.push({ targetPath, address, choice });
  }
  for (const { targetPath, address, choice } of addressedChoices) {
    const targetDynamic =
      address.localId === undefined
        ? dynamic
        : helperDynamic.get(address.localId)!;
    if (choiceAt(address.localId, address.port, targetDynamic) === undefined) {
      errors.push(
        diag(
          "error",
          "replace.target.dynamicInactive",
          `replace: dynamic choice '${targetPath}' does not name a declared choice construct`,
        ),
      );
      continue;
    }
    choices.push({ address, choice });
    // A selected type's settings survive a disconnected input. Validate its
    // rows now so their values are retained until a wire is attached.
    if (
      choiceAt(address.localId, address.port, targetDynamic)?.kind ===
      "typeChoice"
    )
      markTargetConnected(address);
  }
  for (const [targetInput, mapping] of Object.entries(matched.inputs ?? {})) {
    if (
      (mapping.kind !== "link" && mapping.kind !== "copy") ||
      !isConnected(state, mapping.input)
    )
      continue;
    const address = targetAddress(targetInput);
    if (address !== undefined) markTargetConnected(address);
  }
  for (const internal of matched.links ?? []) {
    const address = targetAddress(internal.to);
    if (address !== undefined) markTargetConnected(address);
  }
  const explicitRecords = new Set<string>();
  const preparedInputFamilies = new Map<
    string,
    {
      targetAddress: TargetAddress;
      targetFamily: InputFamily;
      members: readonly string[];
      sourceMembers?: readonly string[];
      sourceFamily?: SourceFamily;
      spread?: { readonly items: readonly Json[]; readonly input: string };
    }
  >();
  for (const [targetFamilyId, mapping] of Object.entries(
    matched.inputFamilies ?? {},
  )) {
    const familyAddress = targetAddress(targetFamilyId);
    const targetFamily =
      familyAddress === undefined
        ? undefined
        : inputFamilyOf(familyAddress.schema, familyAddress.port);
    if (familyAddress === undefined || targetFamily === undefined) {
      errors.push(
        diag(
          "error",
          "replace.target.familyMissing",
          `replace: target input family address '${targetFamilyId}' is invalid or unsupported`,
        ),
      );
      continue;
    }

    let members: readonly string[];
    let sourceFamily: SourceFamily | undefined;
    let sourceFamilyState: DynamicPortState | undefined;
    let spread:
      | { readonly items: readonly Json[]; readonly input: string }
      | undefined;
    if (mapping.kind === "copy") {
      const declaredFamily =
        sourceSchema === undefined
          ? undefined
          : inputFamilyOf(sourceSchema, mapping.sourceFamily);
      const historical = mapping.sourceTemplate;
      if (
        historical !== undefined &&
        sourceSchema !== undefined &&
        (declaredFamily === undefined ||
          declaredFamily.template.length !== historical.inputs.length ||
          declaredFamily.template.some(
            (input, index) => input.id !== historical.inputs[index],
          ))
      ) {
        errors.push(
          diag(
            "error",
            "replace.source.familyTemplate",
            `replace: historical template for '${mapping.sourceFamily}' disagrees with the available predecessor`,
          ),
        );
        continue;
      }
      sourceFamily =
        declaredFamily === undefined
          ? historical === undefined
            ? undefined
            : {
                id: mapping.sourceFamily,
                ...historical,
                records: historical.inputs.length > 1,
              }
          : {
              id: declaredFamily.id,
              inputs: declaredFamily.template.map((input) => input.id),
              records: declaredFamily.group.value === undefined,
            };
      if (sourceFamily === undefined) {
        errors.push(
          diag(
            "error",
            "replace.source.familyMissing",
            `replace: source '${node.type}' has no supported top-level input family '${mapping.sourceFamily}'`,
          ),
        );
        continue;
      }
      sourceFamilyState = node.dynamic?.[mapping.sourceFamily];
      members =
        historicalFamilyMembers.get(mapping) ??
        sourceFamilyState?.members ??
        [];
    } else if (mapping.kind === "spread") {
      const records = targetFamily.group.value === undefined;
      const takes = records
        ? targetFamily.template.find((input) => input.id === mapping.member)
        : mapping.member === undefined
          ? targetFamily.template[0]
          : undefined;
      if (takes === undefined) {
        errors.push(
          diag(
            "error",
            "replace.target.inputMissing",
            records
              ? `replace: a spread into family '${targetFamilyId}' names no template input of its members to take each item`
              : `replace: family '${targetFamilyId}' is a group of values; a spread into it names no member input`,
          ),
        );
        continue;
      }
      const stored = node.values[mapping.input];
      if (stored !== undefined && !Array.isArray(stored)) {
        errors.push(
          diag(
            "error",
            "replace.spread.notList",
            `replace: stored value of '${mapping.input}' is not a list; cannot spread`,
          ),
        );
        continue;
      }
      const items = stored ?? [];
      const limit = memberLimitOf(targetFamily.group);
      if (items.length > limit) {
        const dropped = items
          .slice(limit)
          .map((item) =>
            typeof item === "string" ? item : JSON.stringify(item),
          );
        warnings.push(
          diag(
            "warning",
            "replace.spread.dropped",
            `replace: kept the first ${limit} of ${items.length} items of '${mapping.input}'; dropped ${dropped.join(", ")}`,
          ),
        );
      }
      spread = { items: items.slice(0, limit), input: takes.id };
      members = Array.from(
        {
          length: Math.max(spread.items.length, targetFamily.group.minMembers),
        },
        (_, index) => memberKeyAt(targetFamily.group.keys, index) ?? "",
      );
    } else {
      members = expandInputFamilyMembers(mapping).map(
        (member) => member.suffix,
      );
      if (targetFamily.group.value === undefined)
        for (const member of members)
          explicitRecords.add(`${targetFamilyId}.${member}`);
    }

    const sourceMembers = members;
    if (mapping.kind === "copy" && mapping.memberIds === "targetPositions") {
      const keys = targetFamily.group.keys;
      let retainMemberIds = false;
      if (historicalFamilyMembers.has(mapping)) {
        const canonicalMembers = sourceMembers.every((member) => {
          const position = keyPosition(keys, member);
          return (
            position !== undefined &&
            position < memberLimitOf(targetFamily.group) &&
            memberKeyAt(keys, position) === member
          );
        });
        retainMemberIds =
          mapping.sourceFamily === familyAddress.port && canonicalMembers;
        if (!retainMemberIds) migrationEvidence = true;
      }
      if (!retainMemberIds)
        members = sourceMembers.map(
          (_, index) => memberKeyAt(keys, index) ?? "",
        );
    }
    if (!familyMembersAreAdmitted(targetFamily, members)) {
      errors.push(
        diag(
          "error",
          "replace.target.familyMembers",
          `replace: target family '${targetFamilyId}' does not admit the ordered members [${members.join(", ")}]`,
        ),
      );
      continue;
    }
    const targetDynamic =
      familyAddress.localId === undefined
        ? dynamic
        : helperDynamic.get(familyAddress.localId)!;
    targetDynamic[familyAddress.port] = {
      ...targetDynamic[familyAddress.port],
      ...familyDynamicState(targetFamily.group, members, sourceFamilyState),
      ...(mapping.kind === "copy" &&
      mapping.memberIds === "targetPositions" &&
      sourceFamilyState?.memberLabels !== undefined
        ? {
            memberLabels: Object.fromEntries(
              sourceMembers.flatMap((member, index) => {
                const label = sourceFamilyState.memberLabels![member];
                return label === undefined ? [] : [[members[index]!, label]];
              }),
            ),
          }
        : {}),
    };
    preparedInputFamilies.set(targetFamilyId, {
      targetAddress: familyAddress,
      targetFamily,
      members,
      ...(mapping.kind === "copy" ? { sourceMembers } : {}),
      ...(sourceFamily !== undefined ? { sourceFamily } : {}),
      ...(spread !== undefined ? { spread } : {}),
    });
  }

  if (rule.migration !== undefined && !migrationEvidence)
    return { diagnostics: errors };

  const activeInputs = new Map<string, ReadonlyMap<string, ElaboratedInput>>();
  const dormantCopies = new Map<string, ReadonlyMap<string, ElaboratedInput>>();
  const activeOutputs = new Map<string, ReadonlySet<string>>();
  const recordOutputs = new Set<string>();
  const targetKey = (localId: string | undefined): string => localId ?? "";
  const choicesByTarget = new Map<string, typeof choices>();
  for (const choice of choices) {
    const key = targetKey(choice.address.localId);
    const grouped = choicesByTarget.get(key);
    if (grouped === undefined) choicesByTarget.set(key, [choice]);
    else grouped.push(choice);
  }
  const targetSchemas = new Map<string, NodeSchema>([
    ["", target],
    ...[...helperTargets].map(
      ([localId, helper]) => [localId, helper.schema] as const,
    ),
  ]);
  const dynamicTargetKeys = ["", ...helperTargets.keys()].filter((key) => {
    if (choicesByTarget.has(key)) return true;
    const schema = key === "" ? target : helperTargets.get(key)!.schema;
    return allRowsOf(schema.body).some(
      (row) =>
        row.kind === "group" ||
        row.kind === "choice" ||
        row.kind === "typeChoice",
    );
  });
  for (const key of dynamicTargetKeys) {
    const grouped = choicesByTarget.get(key) ?? [];
    const localId = key === "" ? undefined : key;
    const schema = targetSchemas.get(key)!;
    const targetValues =
      localId === undefined ? values : helperValues.get(localId)!;
    const targetDynamic =
      localId === undefined ? dynamic : helperDynamic.get(localId)!;
    const connectedPorts = targetConnectedPorts.get(key) ?? new Set<string>();
    const connectivity: Connectivity =
      connectedPorts.size === 0
        ? EMPTY_CONNECTIVITY
        : {
            isInputConnected: (port) => connectedPorts.has(port),
            isOutputConnected: () => false,
            inputPorts: () => [...connectedPorts],
          };
    const elaborated = elaborateInterface(
      schema,
      { values: targetValues, dynamic: targetDynamic },
      connectivity,
      { promoteGhosts: false },
    );
    for (const diagnostic of elaborated.diagnostics) {
      if (
        diagnostic.severity === "error" ||
        diagnostic.code === "elab.combo.unknownOption" ||
        diagnostic.code === "elab.slot.unknownVariant"
      )
        errors.push(
          diag(
            "error",
            "replace.target.dynamicInvalid",
            `replace: ${diagnostic.message}`,
          ),
        );
    }
    const inputs = new Map<string, ElaboratedInput>();
    const activeChoices = new Set(Object.keys(elaborated.choices ?? {}));
    for (const input of elabInputsOf(elaborated)) {
      if (input.apiName !== undefined) inputs.set(input.apiName, input);
      // A required type choice with nothing stored is refused by elaboration;
      // a wired optional one needs its variant too.
      if (
        input.origin.kind === "slot" &&
        input.origin.variants !== undefined &&
        input.origin.selected === undefined &&
        input.spec.optional &&
        connectedPorts.has(input.origin.construct)
      ) {
        errors.push(
          diag(
            "error",
            "replace.target.dynamicInvalid",
            `replace: ${schema.type}.${input.origin.construct} has no stored choice`,
          ),
        );
      }
      if (
        (input.ancestry?.length ?? 0) === 0 &&
        (input.origin.kind === "selector" ||
          (input.origin.kind === "slot" && input.origin.variants !== undefined))
      )
        activeChoices.add(input.origin.construct);
      if (
        (input.origin.kind === "branch" || input.origin.kind === "dependent") &&
        input.spec.widget?.default !== undefined &&
        input.spec.forceInput !== true
      )
        targetValues[valueKeyOf(input)] = input.spec.widget.default as Json;
    }
    for (const choice of grouped) {
      if (!activeChoices.has(choice.address.port)) {
        const path = choice.address.port;
        const declared = choiceAt(localId, path, targetDynamic);
        if (
          localId === undefined &&
          node.dynamic?.[path]?.selected === choice.choice &&
          declared?.kind === "choice" && !declared.leader &&
          declared.options.some((option) => option.key === choice.choice)
        ) continue;
        errors.push(
          diag(
            "error",
            "replace.target.dynamicInactive",
            `replace: dynamic choice '${choice.address.port}' is unknown or inactive on target '${schema.type}'`,
          ),
        );
      }
    }
    const automaticChoices = grouped.filter((choice) => {
      const declared = choiceAt(localId, choice.address.port, targetDynamic);
      return declared?.kind === "choice" && declared.leader !== undefined;
    });
    // A rule checks automatic choices, but must not pin their future results.
    for (const choice of automaticChoices)
      delete targetDynamic[choice.address.port];
    activeInputs.set(key, inputs);
    const copiedPaths = new Set(
      Object.entries(matched.inputs ?? {}).flatMap(([path, mapping]) => {
        const address = targetAddress(path);
        return mapping.kind === "copy" &&
          address !== undefined &&
          targetKey(address.localId) === key &&
          !inputs.has(address.port)
          ? [address.port]
          : [];
      }),
    );
    if (copiedPaths.size > 0) {
      const census = elaborateInterface(
        schema,
        { values: targetValues, dynamic: targetDynamic },
        connectivity,
        { promoteGhosts: false, includeDormant: true },
      );
      dormantCopies.set(
        key,
        new Map(
          elabInputsOf(census)
            .filter(
              (input) =>
                input.inactiveOption &&
                (input.ancestry?.length ?? 0) === 0 &&
                (input.origin.kind === "branch" ||
                  input.origin.kind === "dependent") &&
                copiedPaths.has(input.address.port),
            )
            .map((input) => [input.address.port, input]),
        ),
      );
    }
    const outputs = new Set<string>();
    for (const output of elabOutputsOf(elaborated)) {
      if (output.wireable === false) continue;
      const port = output.address.port;
      if (!output.ancestry?.length) outputs.add(port);
      else {
        const address = localId === undefined ? port : `${localId}:${port}`;
        if (explicitRecords.has(address.slice(0, address.lastIndexOf("."))))
          recordOutputs.add(address);
      }
    }
    activeOutputs.set(key, outputs);
  }

  const activeTargetOutput = (address: TargetAddress): boolean =>
    activeOutputs.get(targetKey(address.localId))?.has(address.port) ??
    staticTargetOutput(address.schema, address.port) !== undefined;
  const activeTargetElaboratedInput = (
    address: TargetAddress,
  ): ElaboratedInput | undefined =>
    activeInputs.get(targetKey(address.localId))?.get(address.port);
  const familyOwnsTargetInput = (address: TargetAddress): boolean =>
    [...preparedInputFamilies.values()].some(
      (prepared) =>
        prepared.targetAddress.localId === address.localId &&
        prepared.members.some((member) =>
          prepared.targetFamily.template.some(
            (input) =>
              familyInputPath(prepared.targetFamily, member, input.id) ===
              address.port,
          ),
        ),
    );
  const activeTargetInput = (
    address: TargetAddress,
    allowDormantCopy = false,
  ): InputSpec | undefined => {
    // Explicit copies may retain an inactive field without selecting its branch.
    const elaborated =
      activeTargetElaboratedInput(address) ??
      (allowDormantCopy
        ? dormantCopies.get(targetKey(address.localId))?.get(address.port)
        : undefined);
    if (elaborated !== undefined)
      return elaborated.origin.kind === "selector"
        ? undefined
        : elaborated.spec;
    if (activeInputs.has(targetKey(address.localId))) return undefined;
    return staticTargetInput(address.schema, address.port);
  };
  const targetValueKey = (address: TargetAddress): string => {
    const elaborated = activeTargetElaboratedInput(address);
    return elaborated === undefined ? address.port : valueKeyOf(elaborated);
  };
  const targetGraphPort = (address: TargetAddress): string =>
    activeTargetElaboratedInput(address)?.address.port ?? address.port;

  for (const [localId, helper] of helperTargets) {
    const complete = helperValues.get(localId)!;
    for (const [inputId, value] of Object.entries(
      matched.nodes?.[localId]?.values ?? {},
    )) {
      const address = {
        localId,
        nodeId: helper.nodeId,
        port: inputId,
        schema: helper.schema,
      };
      const spec = activeTargetInput(address);
      if (!spec || familyOwnsTargetInput(address)) {
        errors.push(
          diag(
            "error",
            "replace.target.inputMissing",
            `replace: helper '${localId}' has no active input '${inputId}'`,
          ),
        );
      } else if (spec.widget === undefined) {
        errors.push(
          diag(
            "error",
            "replace.target.notWidget",
            `replace: helper input '${localId}:${inputId}' has no widget; cannot write a value`,
          ),
        );
      } else complete[targetValueKey(address)] = value;
    }
  }
  const inputRewires: NodeReplacePlan["inputRewires"][number][] = [];
  const netSinkMoves = new Map<
    string,
    { fromPort: string; to: TargetAddress }[]
  >();
  const memberInputNetMoves = new Map<
    string,
    { from: PortRef; to: PortRef }[]
  >();
  const inputEndpointMoves: {
    from: PortRef;
    to: PortRef;
    target: TargetAddress;
  }[] = [];
  /** Source inputs whose CONNECTION a mapping consumed (moves are exclusive). */
  const consumedConnections = new Set<string>();
  /** Source controllers copied to at least one target widget. */
  const consumedControllers = new Set<string>();
  /** Where each source input's connection landed (same-port moves included). */
  const connectionMoves = new Map<string, TargetAddress>();
  /** Active target widgets reached by a source widget mapping. */
  const widgetMoves = new Map<string, TargetAddress[]>();

  const recordWidgetMove = (
    sourceInput: string,
    address: TargetAddress,
    spec: InputSpec,
  ): void => {
    if (spec.widget === undefined || spec.forceInput === true) return;
    const moves = widgetMoves.get(sourceInput);
    if (moves === undefined) widgetMoves.set(sourceInput, [address]);
    else moves.push(address);
  };

  const copyValueTo = (
    address: TargetAddress,
    mapping: Extract<MappingSource, { kind: "value" | "copy" }>,
    sourceInput = mapping.input,
    copyController: boolean,
  ): void => {
    const spec = activeTargetInput(address, mapping.kind === "copy");
    const socketLiteral =
      mapping.kind === "copy" &&
      spec !== undefined &&
      spec.widget === undefined &&
      address.schema.selector?.input !== address.port;
    // Historical choices can store their value only in `selected`. A
    // TypeChoice pick describes the socket, not a literal to copy.
    let raw = storedSourceValue(state, sourceInput);
    if (
      mapping.kind === "copy" &&
      state.node.values[sourceInput] === undefined &&
      raw !== undefined &&
      (spec?.widget === undefined ||
        !normalizedComboOptions(spec.widget).some(
          (option) => option.value === raw,
        ) ||
        (sourceOutputSchema !== undefined &&
          declaredChoiceAt(sourceOutputSchema, sourceInput, node.dynamic ?? {})
            ?.kind === "typeChoice"))
    ) {
      raw = undefined;
    }
    const ctrl = copyController
      ? state.node.controllers?.[sourceInput]
      : undefined;
    if (raw === undefined) {
      // An omitted automatic value follows the source. Seeding the target's
      // widget default can pin a different value, e.g. zero instead of width.
      if (
        mapping.kind === "copy" && spec?.automatic && sourceElaboration &&
        elabInputsOf(sourceElaboration).some(input =>
          valueKeyOf(input) === sourceInput && input.spec.automatic !== undefined)
      ) {
        const targetValues = address.localId === undefined ? values : helperValues.get(address.localId)!;
        delete targetValues[targetValueKey(address)];
      }
      if (ctrl !== undefined) {
        const targetControllers =
          address.localId === undefined
            ? controllers
            : helperControllers.get(address.localId)!;
        targetControllers[targetValueKey(address)] = ctrl;
        consumedControllers.add(sourceInput);
      }
      return; // nothing stored; target keeps its default
    }
    let out: Json = raw;
    if (
      socketLiteral &&
      canonicalTypeIdOf(spec.type) === undefined &&
      parseTypedLiteralWire(raw) === undefined
    ) {
      const sourceSpec =
        sourceOutputSchema === undefined
          ? undefined
          : elabInputsOf(
              elaborateInterface(
                sourceOutputSchema,
                node,
                buildGraphConnectivity(def)(node.id),
              ),
            ).find((input) => valueKeyOf(input) === sourceInput)?.spec;
      const sourceType =
        sourceSpec === undefined
          ? undefined
          : (assetSourceTypeOf(sourceSpec, raw) ??
            canonicalTypeIdOf(sourceSpec.type));
      if (sourceType === undefined) {
        errors.push(
          diag(
            "error",
            "replace.value.typeUnknown",
            `replace: cannot preserve the runtime type of '${sourceInput}' on '${address.port}'`,
          ),
        );
        return;
      }
      out = typedLiteralWire(sourceType, raw);
    }
    if (mapping.kind === "value" && mapping.transform) {
      const t = mapping.transform;
      if (t.kind === "prefix") {
        if (typeof raw !== "string") {
          errors.push(
            diag(
              "error",
              "replace.transform.prefix",
              `replace: '${mapping.input}' is not text; cannot prefix`,
            ),
          );
          return;
        }
        out = t.text + raw;
      } else if (t.kind === "enumRename") {
        if (typeof raw !== "string" || t.map[raw] === undefined) {
          errors.push(
            diag(
              "error",
              "replace.transform.enum",
              `replace: value '${String(raw)}' of '${mapping.input}' has no rename mapping`,
            ),
          );
          return;
        }
        out = t.map[raw]!;
      } else if (t.kind === "field") {
        let member: Json | undefined = raw;
        for (const key of t.path) {
          member =
            member !== null &&
            typeof member === "object" &&
            !Array.isArray(member) &&
            Object.hasOwn(member, key)
              ? (member as Readonly<Record<string, Json>>)[key]
              : undefined;
          if (member === undefined) return;
        }
        out = member;
      } else {
        if (typeof raw !== "number") {
          errors.push(
            diag(
              "error",
              "replace.transform.scale",
              `replace: '${mapping.input}' is not a number; cannot scale`,
            ),
          );
          return;
        }
        out = raw * t.factor + (t.offset ?? 0);
      }
    }
    const targetValues =
      address.localId === undefined
        ? values
        : helperValues.get(address.localId)!;
    targetValues[targetValueKey(address)] = out;
    if (ctrl !== undefined) {
      const targetControllers =
        address.localId === undefined
          ? controllers
          : helperControllers.get(address.localId)!;
      targetControllers[targetValueKey(address)] = ctrl;
      consumedControllers.add(sourceInput);
    }
  };

  const moveConnectionTo = (
    address: TargetAddress,
    sourceInput: string,
  ): void => {
    if (consumedConnections.has(sourceInput)) {
      errors.push(
        diag(
          "error",
          "replace.link.doubleConsume",
          `replace: two mappings both move the connection of '${sourceInput}'`,
        ),
      );
      return;
    }
    consumedConnections.add(sourceInput);
    const graphAddress = { ...address, port: targetGraphPort(address) };
    connectionMoves.set(sourceInput, graphAddress);
    if (graphAddress.nodeId === nodeId && graphAddress.port === sourceInput)
      return; // same port id: nothing moves
    for (const linkId of state.linksIn.get(sourceInput) ?? [])
      inputRewires.push({
        link: linkId,
        port: graphAddress.port,
        ...(graphAddress.nodeId !== nodeId
          ? { node: graphAddress.nodeId }
          : {}),
      });
    for (const netId of state.netsIn.get(sourceInput) ?? []) {
      const moves = netSinkMoves.get(netId);
      const move = { fromPort: sourceInput, to: graphAddress };
      if (moves) moves.push(move);
      else netSinkMoves.set(netId, [move]);
    }
  };

  for (const [targetInput, mapping] of Object.entries(matched.inputs ?? {})) {
    const address = targetAddress(targetInput);
    if (!address) {
      errors.push(
        diag(
          "error",
          "replace.target.address",
          `replace: target input address '${targetInput}' is invalid`,
        ),
      );
      continue;
    }
    const storedState = scopeRowsOf(address.schema.body).find(
      (row) => row.kind === "state" && row.id === address.port,
    );
    if (storedState !== undefined) {
      // State is persisted without a field or socket, so only its value moves.
      if (
        mapping.kind === "link" ||
        (mapping.kind === "copy" && isConnected(state, mapping.input))
      ) {
        errors.push(
          diag(
            "error",
            "replace.target.notConnectable",
            `replace: target state '${targetInput}' has no socket; cannot move a connection`,
          ),
        );
      } else if (mapping.kind === "constant") {
        (address.localId === undefined
          ? values
          : helperValues.get(address.localId)!)[address.port] = mapping.value;
      } else {
        copyValueTo(address, mapping, mapping.input, false);
      }
      continue;
    }
    if (
      !activeInputs.has(targetKey(address.localId)) &&
      staticTargetInput(address.schema, address.port) === undefined &&
      (address.port.includes(".") || address.port.includes("#"))
    ) {
      errors.push(
        diag(
          "error",
          "replace.target.dynamicPath",
          `replace: target input '${targetInput}' is a dynamic member path; rules map static inputs only`,
        ),
      );
      continue;
    }
    const spec = activeTargetInput(address, mapping.kind === "copy");
    if (!spec || familyOwnsTargetInput(address)) {
      errors.push(
        diag(
          "error",
          "replace.target.inputMissing",
          `replace: target '${matched.to}' has no active input '${targetInput}'`,
        ),
      );
      continue;
    }
    const writesValue =
      mapping.kind === "constant" ||
      mapping.kind === "value" ||
      mapping.kind === "copy";
    // A selector input stores its pick without a widget.
    const holdsValue =
      spec.widget !== undefined ||
      spec.ext?.["default"] !== undefined ||
      address.schema.selector?.input === address.port;
    if (writesValue && !holdsValue && mapping.kind !== "copy") {
      errors.push(
        diag(
          "error",
          "replace.target.notWidget",
          `replace: target input '${targetInput}' has no widget; cannot write a value`,
        ),
      );
      continue;
    }
    if (mapping.kind === "value" || mapping.kind === "copy")
      recordWidgetMove(mapping.input, address, spec);
    switch (mapping.kind) {
      case "constant":
        (address.localId === undefined
          ? values
          : helperValues.get(address.localId)!)[targetValueKey(address)] =
          mapping.value;
        break;
      case "value":
        copyValueTo(
          address,
          mapping,
          mapping.input,
          spec.widget?.controller !== undefined,
        );
        break;
      case "link":
        moveConnectionTo(address, mapping.input);
        break;
      case "copy":
        copyValueTo(
          address,
          mapping,
          mapping.input,
          spec.widget?.controller !== undefined,
        );
        moveConnectionTo(address, mapping.input);
        break;
    }
  }

  const applyFamilyMember = (
    familyAddress: TargetAddress,
    family: InputFamily,
    suffix: string,
    mappings: Readonly<Record<string, MappingSource>>,
    sourceInput: (
      mapping: Exclude<MappingSource, { kind: "constant" }>,
    ) => string | undefined,
  ): void => {
    const targetValues =
      familyAddress.localId === undefined
        ? values
        : helperValues.get(familyAddress.localId)!;
    for (const slot of family.template) {
      if (slot.widget?.default !== undefined)
        targetValues[familyInputPath(family, suffix, slot.id)] = slot.widget
          .default as Json;
    }
    for (const [targetInput, mapping] of Object.entries(mappings)) {
      const spec = family.template.find(
        (candidate) => candidate.id === targetInput,
      );
      if (spec === undefined) {
        errors.push(
          diag(
            "error",
            "replace.target.inputMissing",
            `replace: target family '${family.id}' has no template input '${targetInput}'`,
          ),
        );
        continue;
      }
      const address: TargetAddress = {
        ...(familyAddress.localId !== undefined
          ? { localId: familyAddress.localId }
          : {}),
        nodeId: familyAddress.nodeId,
        port: familyInputPath(family, suffix, targetInput),
        schema: familyAddress.schema,
      };
      if (mapping.kind === "constant") {
        if (spec.widget === undefined) {
          errors.push(
            diag(
              "error",
              "replace.target.notWidget",
              `replace: target family input '${family.id}.${targetInput}' has no widget; cannot write a value`,
            ),
          );
        } else targetValues[address.port] = mapping.value;
        continue;
      }
      const source = sourceInput(mapping);
      if (source === undefined) continue;
      if (mapping.kind === "value" || mapping.kind === "copy")
        recordWidgetMove(source, address, spec);
      if (mapping.kind === "value") {
        if (spec.widget === undefined) {
          errors.push(
            diag(
              "error",
              "replace.target.notWidget",
              `replace: target family input '${family.id}.${targetInput}' has no widget; cannot write a value`,
            ),
          );
        } else
          copyValueTo(
            address,
            mapping,
            source,
            spec.widget.controller !== undefined,
          );
      } else if (mapping.kind === "link") {
        moveConnectionTo(address, source);
      } else {
        copyValueTo(
          address,
          mapping,
          source,
          spec.widget?.controller !== undefined,
        );
        moveConnectionTo(address, source);
      }
    }
  };

  for (const [targetFamilyId, mapping] of Object.entries(
    matched.inputFamilies ?? {},
  )) {
    const prepared = preparedInputFamilies.get(targetFamilyId);
    if (prepared === undefined) continue;
    const {
      targetAddress: familyAddress,
      targetFamily,
      members,
      sourceMembers,
      sourceFamily,
      spread,
    } = prepared;

    if (mapping.kind === "copy") {
      const copied = mapping as Extract<InputFamilyMapping, { kind: "copy" }>;
      for (const [index, member] of members.entries()) {
        const sourceMember = sourceMembers![index]!;
        applyFamilyMember(
          familyAddress,
          targetFamily,
          member,
          copied.inputs,
          (source) => {
            if (sourceFamily!.inputs.includes(source.input)) {
              const memberPath = `${sourceFamily!.id}.${sourceMember}`;
              return sourceFamily!.records
                ? `${memberPath}.${source.input}`
                : memberPath;
            }
            errors.push(
              diag(
                "error",
                "replace.source.inputMissing",
                `replace: source family '${copied.sourceFamily}' has no template input '${source.input}'`,
              ),
            );
            return undefined;
          },
        );
        if (copied.memberIds === "targetPositions") {
          for (const input of sourceFamily!.inputs) {
            const memberPath = `${sourceFamily!.id}.${sourceMember}`;
            const sourceInput = sourceFamily!.records
              ? `${memberPath}.${input}`
              : memberPath;
            const destination = connectionMoves.get(sourceInput);
            if (destination === undefined) continue;
            const from: PortRef = {
              node: asNodeId(nodeId),
              port: asPortId(sourceInput),
            };
            const to: PortRef = {
              node: asNodeId(destination.nodeId),
              port: asPortId(destination.port),
            };
            inputEndpointMoves.push({ from, to, target: destination });
            for (const link of Object.values(def.links)) {
              if (!isPortEndpoint(link.to) || !samePortRef(link.to, from))
                continue;
              const rewire = {
                link: link.id,
                port: to.port,
                ...(to.node === nodeId ? {} : { node: to.node }),
                fromPort: from.port,
              };
              const existing = inputRewires.findIndex(
                (entry) => entry.link === link.id,
              );
              if (existing < 0) inputRewires.push(rewire);
              else inputRewires[existing] = rewire;
            }
            for (const net of Object.values(def.nets)) {
              if (!net.sinks.some((sink) => samePortRef(sink, from))) continue;
              const moves = memberInputNetMoves.get(net.id) ?? [];
              moves.push({ from, to });
              memberInputNetMoves.set(net.id, moves);
            }
          }
        }
      }
    } else if (mapping.kind === "spread") {
      const targetValues =
        familyAddress.localId === undefined
          ? values
          : helperValues.get(familyAddress.localId)!;
      for (const [index, member] of members.entries()) {
        applyFamilyMember(
          familyAddress,
          targetFamily,
          member,
          {},
          () => undefined,
        );
        const item = spread!.items[index];
        if (item !== undefined)
          targetValues[familyInputPath(targetFamily, member, spread!.input)] =
            item;
      }
    } else {
      for (const member of expandInputFamilyMembers(mapping))
        applyFamilyMember(
          familyAddress,
          targetFamily,
          member.suffix,
          member.inputs,
          (source) => source.input,
        );
    }
  }

  const selectingInputs = new Set(
    rule.cases.flatMap((candidate) => [
      ...(candidate.when === undefined
        ? []
        : comparedPredicateInputs(candidate.when)),
      ...(candidate.notices ?? []).flatMap((notice) =>
        comparedPredicateInputs(notice.when),
      ),
    ]),
  );
  let decline: ReplacementPlanResult["decline"];
  for (const input of selectingInputs) {
    const wired = isConnected(state, input) && !consumedConnections.has(input);
    const controlled =
      Object.hasOwn(node.controllers ?? {}, input) &&
      !consumedControllers.has(input);
    if (!wired && !controlled) continue;
    decline ??= { input, kind: wired ? "wired" : "controlled" };
    errors.push({
      ...diag(
        "error",
        "replace.case.runtimeInput",
        `Not converted: ${input} is ${wired ? "wired" : "controlled"}, and the match depends on its value.`,
      ),
      data: { input, wired, controlled },
    });
  }
  if (decline !== undefined) return { diagnostics: errors, decline };

  if (rule.migration !== undefined) {
    for (const input of rule.migration.historicalInputs) {
      const hasConnection =
        (state.linksIn.get(input)?.length ?? 0) > 0 ||
        (state.netsIn.get(input)?.length ?? 0) > 0;
      const hasController = Object.hasOwn(node.controllers ?? {}, input);
      if (
        (hasConnection && !consumedConnections.has(input)) ||
        (hasController && !consumedControllers.has(input))
      ) {
        errors.push(
          diag(
            "error",
            "replace.migration.inactiveRuntime",
            `replace: runtime state on inactive historical input '${input}' cannot be migrated`,
          ),
        );
      }
    }
  } else {
    for (const input of Object.keys(state.node.controllers ?? {})) {
      if (consumedControllers.has(input)) continue;
      warnings.push(
        diag(
          "warning",
          "replace.controller.dropped",
          `replace: controller on '${input}' has no widget mapping and will be removed`,
        ),
      );
    }
  }

  // Unconsumed incoming connections are dropped EXPLICITLY - and force review.
  const dropLinks: string[] = [];
  if (rule.migration !== undefined) dropLinks.push(...migrationInvalidTapLinks);
  const droppedSinkPorts = new Set<string>();
  const describedDiscards = new Set(matched.warningInputs ?? []);
  for (const [input, linkIds] of state.linksIn) {
    if (consumedConnections.has(input)) continue;
    if (!migrationHistoricalInputs.has(input) && !describedDiscards.has(input))
      warnings.push(
        diag(
          "warning",
          "replace.link.dropped",
          `replace: connection into '${input}' has no mapping and will be removed`,
        ),
      );
    dropLinks.push(...linkIds);
  }
  for (const [input] of state.netsIn) {
    if (consumedConnections.has(input)) continue;
    if (!migrationHistoricalInputs.has(input) && !describedDiscards.has(input))
      warnings.push(
        diag(
          "warning",
          "replace.net.sinkDropped",
          `replace: net sink on '${input}' has no mapping and will be removed`,
        ),
      );
    droppedSinkPorts.add(input);
  }

  // -- Outputs: preserve downstream links/nets via the (injective) map -------
  const sourceToTarget = new Map<string, TargetOutputAddress>();
  for (const [targetOutput, sourceOutput] of Object.entries(
    matched.outputs ?? {},
  )) {
    const address = targetAddress(targetOutput);
    if (!address) {
      errors.push(
        diag(
          "error",
          "replace.target.address",
          `replace: target output address '${targetOutput}' is invalid`,
        ),
      );
      continue;
    }
    const record = recordOutputs.has(targetOutput);
    const available = activeTargetOutput(address) || record;
    if (
      !available &&
      (address.port.includes(".") || address.port.includes("#"))
    ) {
      errors.push(
        diag(
          "error",
          "replace.target.dynamicPath",
          `replace: target output '${targetOutput}' is not an active output of an explicitly mapped member`,
        ),
      );
      continue;
    }
    if (!available) {
      errors.push(
        diag(
          "error",
          "replace.target.outputMissing",
          `replace: target '${matched.to}' has no static output '${targetOutput}'`,
        ),
      );
      continue;
    }
    if (sourceToTarget.has(sourceOutput)) {
      errors.push(
        diag(
          "error",
          "replace.output.doubleConsume",
          `replace: source output '${sourceOutput}' is mapped to two target outputs`,
        ),
      );
      continue;
    }
    sourceToTarget.set(
      sourceOutput,
      record ? { ...address, member: true } : address,
    );
  }

  const sourceFamilyToTarget = new Map<
    string,
    {
      target: TargetOutputAddress;
      members: ReadonlySet<string>;
    }
  >();
  const expectedTargetFamilies = new Map<string, readonly string[]>();
  const sourceInterface = ():
    | ReturnType<typeof elaborateInterface>
    | undefined => {
    if (sourceSchema === undefined) return undefined;
    if (sourceElaboration === undefined) {
      sourceElaboration = elaborateInterface(
        sourceSchema,
        node,
        buildGraphConnectivity(def)(node.id),
        { promoteGhosts: false },
      );
    }
    return sourceElaboration;
  };
  for (const [targetFamilyId, mapping] of Object.entries(
    matched.outputFamilies ?? {},
  )) {
    const targetFamily = outputFamilyOf(target, targetFamilyId);
    if (targetFamily === undefined) {
      errors.push(
        diag(
          "error",
          "replace.target.outputFamilyMissing",
          `replace: target '${matched.to}' has no top-level group of output values '${targetFamilyId}'`,
        ),
      );
      continue;
    }
    let members: readonly string[];
    if (mapping.kind === "copy") {
      if (
        sourceSchema !== undefined &&
        outputFamilyOf(sourceSchema, mapping.sourceFamily) === undefined
      ) {
        errors.push(
          diag(
            "error",
            "replace.source.outputFamilyMissing",
            `replace: source '${node.type}' has no top-level group of output values '${mapping.sourceFamily}'`,
          ),
        );
        continue;
      }
      // Without the source's schema, the members are those the target makes
      // from the mapped values.
      const elaborated =
        sourceSchema === undefined
          ? elaborateInterface(
              target,
              { values, dynamic },
              EMPTY_CONNECTIVITY,
              { promoteGhosts: false },
            )
          : sourceInterface();
      const sourceMembers =
        elaborated &&
        groupMembersOf(
          elaborated,
          sourceSchema === undefined ? targetFamilyId : mapping.sourceFamily,
        );
      if (
        elaborated === undefined ||
        elaborated.diagnostics.some(
          (diagnostic) => diagnostic.severity === "error",
        ) ||
        sourceMembers === undefined
      ) {
        errors.push(
          diag(
            "error",
            "replace.source.outputFamilyInvalid",
            `replace: source output family '${mapping.sourceFamily}' cannot be elaborated from its stored state`,
          ),
        );
        continue;
      }
      members = sourceMembers;
      if (sourceFamilyToTarget.has(mapping.sourceFamily)) {
        errors.push(
          diag(
            "error",
            "replace.outputFamily.doubleConsume",
            `replace: source output family '${mapping.sourceFamily}' is mapped more than once`,
          ),
        );
        continue;
      }
      sourceFamilyToTarget.set(mapping.sourceFamily, {
        target: { nodeId, port: targetFamilyId, schema: target },
        members: new Set(members),
      });
    } else {
      members = mapping.members.map((member) => member.suffix);
      for (const member of mapping.members) {
        if (sourceToTarget.has(member.output)) {
          errors.push(
            diag(
              "error",
              "replace.output.doubleConsume",
              `replace: source output '${member.output}' is mapped more than once`,
            ),
          );
          continue;
        }
        sourceToTarget.set(member.output, {
          nodeId,
          port: `${targetFamilyId}.${member.suffix}`,
          schema: target,
          member: true,
        });
      }
    }
    // A group grown by hand stores its members; a counted group's members
    // follow its formula, which the mapped inputs feed. Either way the target
    // must elaborate exactly these members (checked below).
    if (typeof targetFamily.grows === "string") {
      dynamic[targetFamilyId] = {
        ...dynamic[targetFamilyId],
        ...familyDynamicState(
          targetFamily,
          members,
          node.dynamic?.[targetFamilyId],
        ),
      };
    }
    expectedTargetFamilies.set(targetFamilyId, members);
  }

  const internalLinks: { from: PortRef; to: PortRef }[] = [];
  for (const internal of matched.links ?? []) {
    const from = targetAddress(internal.from);
    const to = targetAddress(internal.to);
    if (!from || !to) {
      errors.push(
        diag(
          "error",
          "replace.target.address",
          `replace: internal link '${internal.from}' -> '${internal.to}' has an invalid address`,
        ),
      );
      continue;
    }
    const available =
      activeTargetOutput(from) || recordOutputs.has(internal.from);
    if (
      (!available && (from.port.includes(".") || from.port.includes("#"))) ||
      (!activeInputs.has(targetKey(to.localId)) &&
        staticTargetInput(to.schema, to.port) === undefined &&
        (to.port.includes(".") || to.port.includes("#")))
    ) {
      errors.push(
        diag(
          "error",
          "replace.target.dynamicPath",
          `replace: internal link '${internal.from}' -> '${internal.to}' uses a dynamic member path`,
        ),
      );
      continue;
    }
    if (!available) {
      errors.push(
        diag(
          "error",
          "replace.target.outputMissing",
          `replace: internal link source '${internal.from}' is not a static output`,
        ),
      );
      continue;
    }
    if (!activeTargetInput(to)) {
      errors.push(
        diag(
          "error",
          "replace.target.inputMissing",
          `replace: internal link destination '${internal.to}' is not an active input`,
        ),
      );
      continue;
    }
    internalLinks.push({
      from: { node: asNodeId(from.nodeId), port: asPortId(from.port) },
      to: { node: asNodeId(to.nodeId), port: asPortId(targetGraphPort(to)) },
    });
  }

  const countOutputTargets = [
    { nodeId, schema: target, values, dynamic },
    ...[...helperTargets].map(([localId, helper]) => ({
      nodeId: helper.nodeId,
      schema: helper.schema,
      values: helperValues.get(localId)!,
      dynamic: helperDynamic.get(localId)!,
    })),
  ];
  for (const plannedTarget of countOutputTargets) {
    if (
      !scopeRowsOf(plannedTarget.schema.body).some(
        (row) => row.kind === "group" && row.value?.kind === "output",
      )
    )
      continue;
    const connectedInputs = new Set<string>();
    for (const [sourceInput, address] of connectionMoves) {
      if (
        address.nodeId === plannedTarget.nodeId &&
        isConnected(state, sourceInput)
      )
        connectedInputs.add(address.port);
    }
    for (const internal of internalLinks) {
      if (internal.to.node === plannedTarget.nodeId)
        connectedInputs.add(internal.to.port);
    }
    const connectivity: Connectivity = {
      isInputConnected: (port) => connectedInputs.has(port),
      isOutputConnected: () => false,
    };
    const elaborated = elaborateInterface(
      plannedTarget.schema,
      {
        values: plannedTarget.values,
        ...(Object.keys(plannedTarget.dynamic).length > 0
          ? { dynamic: plannedTarget.dynamic }
          : {}),
      },
      connectivity,
      { promoteGhosts: false },
    );
    if (
      elaborated.diagnostics.some(
        (diagnostic) => diagnostic.severity === "error",
      )
    ) {
      errors.push(
        diag(
          "error",
          "replace.target.outputFamilyInvalid",
          `${plannedTarget.schema.type}: output families have invalid counts or connections`,
        ),
      );
    }
    if (plannedTarget.nodeId !== nodeId) continue;
    for (const [family, expected] of expectedTargetFamilies) {
      const actual = groupMembersOf(elaborated, family);
      if (
        actual === undefined ||
        actual.length !== expected.length ||
        actual.some((suffix, index) => suffix !== expected[index])
      ) {
        errors.push(
          diag(
            "error",
            "replace.target.outputFamilyMembers",
            `replace: target output family '${family}' does not elaborate the required members [${expected.join(", ")}]`,
          ),
        );
      }
    }
  }

  // -- Boundary bindings: follow the mapping exactly like link endpoints -----
  // The node id survives replacement, so a binding whose port is preserved
  // under the same id needs nothing. A member's binding follows its member. An
  // unmapped binding is an error, never a silent external interface change.
  const boundaryRewires: NonNullable<
    NodeReplacePlan["boundaryRewires"]
  >[number][] = [];
  const migrateBinding = (
    side: "input" | "output",
    itemId: string,
    b: BoundaryBinding,
    alsoIndex?: number,
  ): void => {
    if (b.node !== nodeId) return;
    const label =
      alsoIndex === undefined
        ? `boundary ${side} '${itemId}'`
        : `boundary ${side} '${itemId}' alsoBinds[${alsoIndex}]`;
    const memberMove =
      side === "input" && b.kind === "port"
        ? inputEndpointMoves.find((move) => samePortRef(move.from, b))
        : undefined;
    if (b.kind !== "port") {
      errors.push(
        diag(
          "error",
          "replace.boundary.dynamic",
          `${label}: replacement cannot map the dynamic binding to '${nodeId}'`,
        ),
      );
      return;
    }
    if (memberMove !== undefined) {
      if (!samePortRef(memberMove.from, memberMove.to))
        boundaryRewires.push({
          item: itemId,
          side,
          fromPort: b.port,
          port: memberMove.to.port,
          ...(memberMove.to.node === nodeId
            ? {}
            : { node: memberMove.to.node }),
          ...(alsoIndex === undefined ? {} : { alsoIndex }),
        });
      return;
    }
    const to =
      side === "input"
        ? connectionMoves.get(b.port)
        : sourceToTarget.get(b.port);
    if (to === undefined) {
      errors.push(
        diag(
          "error",
          "replace.boundary.unmapped",
          `${label}: '${nodeId}.${b.port}' has no replacement ${side} mapping`,
        ),
      );
      return;
    }
    if (side === "output" && "member" in to && to.member === true) {
      errors.push(
        diag(
          "error",
          "replace.boundary.dynamicTarget",
          `replace: ${label} would move to a dynamic output member; detach the binding first`,
        ),
      );
      return;
    }
    if (to.nodeId !== nodeId || to.port !== b.port)
      boundaryRewires.push({
        item: itemId,
        side,
        fromPort: b.port,
        port: to.port,
        ...(to.nodeId === nodeId ? {} : { node: to.nodeId }),
        ...(alsoIndex !== undefined ? { alsoIndex } : {}),
      });
  };
  for (const item of boundaryItems(def.boundary, "inputs") ?? []) {
    migrateBinding("input", item.id, item.binds);
    if (item.binds.node === nodeId && item.promoted === true) {
      const to =
        item.binds.kind === "port"
          ? (inputEndpointMoves.find((move) =>
              samePortRef(move.from, item.binds as PortRef),
            )?.target ?? connectionMoves.get(item.binds.port))
          : undefined;
      // A Switch pick also accepts stored boundary values without a widget.
      if (
        to !== undefined &&
        activeTargetInput(to, true)?.widget === undefined &&
        to.schema.selector?.input !== to.port
      )
        errors.push(
          diag(
            "error",
            "replace.boundary.promoted",
            `replace: boundary input '${item.id}' promotes a widget, but target input '${to.port}' has no widget`,
          ),
        );
    }
    item.alsoBinds?.forEach((a, i) => migrateBinding("input", item.id, a, i));
  }
  for (const item of boundaryItems(def.boundary, "outputs") ?? [])
    migrateBinding("output", item.id, item.binds);

  const boundaryGuard: NonNullable<NodeReplacePlan["boundaryGuard"]>[number][] =
    [];
  for (const item of boundaryItems(def.boundary, "inputs") ?? []) {
    if (item.binds.node === nodeId && item.binds.kind === "port") {
      boundaryGuard.push({
        item: item.id,
        side: "input",
        port: item.binds.port,
        ...(item.promoted === true ? { promoted: true } : {}),
      });
    }
    item.alsoBinds?.forEach((a, i) => {
      if (a.node === nodeId && a.kind === "port") {
        boundaryGuard.push({
          item: item.id,
          side: "input",
          port: a.port,
          alsoIndex: i,
        });
      }
    });
  }
  for (const item of boundaryItems(def.boundary, "outputs") ?? []) {
    if (item.binds.node === nodeId && item.binds.kind === "port") {
      boundaryGuard.push({
        item: item.id,
        side: "output",
        port: item.binds.port,
      });
    }
  }

  const outputRewires: {
    link: string;
    port: string;
    node?: string;
    fromPort?: string;
  }[] = [];
  const tapRewires: {
    link: string;
    tap: string;
    fromTap?: string;
    node?: string;
  }[] = [];
  const tapGuards: { link: string; tap: string }[] = [];
  const netSourceRewires: {
    net: string;
    port: string;
    node?: string;
    fromPort?: string;
  }[] = [];
  const dropNets: string[] = [];
  for (const [output, linkIds] of state.linksOut) {
    const to = sourceToTarget.get(output);
    if (to === undefined) {
      warnings.push(
        diag(
          "warning",
          "replace.output.dropped",
          `replace: downstream connections of '${output}' have no mapping and will be removed`,
        ),
      );
      dropLinks.push(...linkIds);
      continue;
    }
    if (to.nodeId !== nodeId || to.port !== output || to.member === true)
      for (const linkId of linkIds)
        outputRewires.push({
          link: linkId,
          port: to.port,
          ...(to.nodeId !== nodeId ? { node: to.nodeId } : {}),
          ...(to.member === true ? { fromPort: output } : {}),
        });
  }
  const preservedMemberLinks = new Set<string>();
  for (const [key, linkIds] of state.memberLinksOut) {
    const { family, suffix } = memberOutputAddress(key);
    const mapping = sourceFamilyToTarget.get(family);
    if (mapping === undefined) continue;
    if (!mapping.members.has(suffix)) {
      errors.push(
        diag(
          "error",
          "replace.source.outputFamilyEndpoint",
          `replace: source output family '${family}' has no member '${suffix}'`,
        ),
      );
      continue;
    }
    for (const linkId of linkIds) {
      preservedMemberLinks.add(linkId);
      outputRewires.push({
        link: linkId,
        port: `${mapping.target.port}.${suffix}`,
        fromPort: `${family}.${suffix}`,
      });
    }
  }
  const droppedMemberLinks = state.memberLinks.filter(
    (linkId) => !preservedMemberLinks.has(linkId),
  );
  if (droppedMemberLinks.length > 0) {
    warnings.push(
      diag(
        "warning",
        "replace.dynamic.dropped",
        `replace: ${droppedMemberLinks.length} unsupported or unmapped dynamic-member connection(s) will be removed`,
      ),
    );
    dropLinks.push(...droppedMemberLinks);
  }
  // Tap links survive when the source and target tap types denote the same
  // values: closed types compare by canonical id;
  // open types keep the exact structural comparison. Deliberately
  // NOT typesCompatible - wildcards and coercions must not keep a tap alive.
  const sameTapType = (a: TypeExpr, b: TypeExpr): boolean => {
    const ca = canonicalTypeIdOf(a);
    const cb = canonicalTypeIdOf(b);
    if (ca !== undefined && cb !== undefined) return ca === cb;
    return canonicalJson(a) === canonicalJson(b);
  };
  for (const [tap, linkIds] of state.tapLinksOut) {
    for (const linkId of linkIds) tapGuards.push({ link: linkId, tap });
    if (migrationHistoricalInputs.has(tap)) {
      const to = connectionMoves.get(tap);
      if (
        to !== undefined &&
        activeTargetInput(to, true)?.widget !== undefined
      ) {
        const targetTap = targetValueKey(to);
        if (to.nodeId !== nodeId || targetTap !== tap) {
          for (const linkId of linkIds) {
            tapRewires.push({
              link: linkId,
              fromTap: tap,
              tap: targetTap,
              ...(to.nodeId !== nodeId ? { node: to.nodeId } : {}),
            });
          }
        }
      } else {
        errors.push(
          diag(
            "error",
            "replace.migration.inactiveRuntime",
            `replace: widget tap on inactive historical input '${tap}' cannot be migrated`,
          ),
        );
      }
      continue;
    }
    const sourceInput =
      sourceSchema === undefined
        ? undefined
        : widgetTapInput(sourceSchema, node, tap);
    const mappedTargets = widgetMoves.get(tap) ?? [];
    const mappedTarget =
      mappedTargets.length === 1 ? mappedTargets[0] : undefined;
    const mappedTargetSpec =
      mappedTarget === undefined
        ? undefined
        : activeTargetInput(mappedTarget, true);
    const targetInput =
      mappedTargets.length === 0
        ? widgetTapInput(target, { values }, tap)
        : mappedTargetSpec === undefined
          ? undefined
          : { spec: mappedTargetSpec };
    if (
      sourceInput !== undefined &&
      targetInput !== undefined &&
      sameTapType(sourceInput.spec.type, targetInput.spec.type)
    ) {
      if (
        mappedTarget !== undefined &&
        (mappedTarget.nodeId !== nodeId || mappedTarget.port !== tap)
      ) {
        for (const linkId of linkIds) {
          tapRewires.push({
            link: linkId,
            tap: mappedTarget.port,
            ...(mappedTarget.nodeId !== nodeId
              ? { node: mappedTarget.nodeId }
              : {}),
          });
        }
      }
      continue;
    }
    warnings.push(
      diag(
        "warning",
        "replace.output.dropped",
        `replace: downstream connections of widget tap '${tap}' are not supported by the target and will be removed`,
      ),
    );
    dropLinks.push(...linkIds);
  }

  const viewRewires: { from: string; to: string; node?: string }[] = [];
  for (const sourceInput of Object.keys(
    document.view.graphs[graphId]?.nodes[nodeId]?.views ?? {},
  )) {
    const moves = widgetMoves.get(sourceInput) ?? [];
    if (moves.length !== 1) continue;
    const to = moves[0]!;
    if (to.nodeId === nodeId && to.port === sourceInput) continue;
    viewRewires.push({
      from: sourceInput,
      to: to.port,
      ...(to.nodeId !== nodeId ? { node: to.nodeId } : {}),
    });
  }
  for (const [output, netIds] of state.netsOut) {
    const to = sourceToTarget.get(output);
    if (to === undefined) {
      warnings.push(
        diag(
          "warning",
          "replace.net.dropped",
          `replace: net(s) sourced from '${output}' have no mapping and will be removed`,
        ),
      );
      dropNets.push(...netIds);
      continue;
    }
    if (to.nodeId !== nodeId || to.port !== output || to.member === true)
      for (const netId of netIds)
        netSourceRewires.push({
          net: netId,
          port: to.port,
          ...(to.nodeId !== nodeId ? { node: to.nodeId } : {}),
          ...(to.member === true ? { fromPort: output } : {}),
        });
  }
  const preservedMemberNets = new Set<string>();
  for (const [key, netIds] of state.memberNetsOut) {
    const { family, suffix } = memberOutputAddress(key);
    const mapping = sourceFamilyToTarget.get(family);
    if (mapping === undefined) continue;
    if (!mapping.members.has(suffix)) {
      errors.push(
        diag(
          "error",
          "replace.source.outputFamilyEndpoint",
          `replace: source output family '${family}' has no member '${suffix}'`,
        ),
      );
      continue;
    }
    for (const netId of netIds) {
      preservedMemberNets.add(netId);
      netSourceRewires.push({
        net: netId,
        port: `${mapping.target.port}.${suffix}`,
        fromPort: `${family}.${suffix}`,
      });
    }
  }
  const droppedMemberNets = state.memberNets.filter(
    (netId) => !preservedMemberNets.has(netId),
  );
  if (droppedMemberNets.length > 0) {
    warnings.push(
      diag(
        "warning",
        "replace.dynamic.dropped",
        `replace: ${droppedMemberNets.length} unsupported or unmapped net(s) sourced from dynamic members will be removed`,
      ),
    );
    dropNets.push(...droppedMemberNets);
  }

  const inputViewRewires: { fromInput: string; input: string }[] = [];
  const dropInputViews: string[] = [];
  for (const input of historicalViewInputs) {
    const moves = widgetMoves.get(input) ?? [];
    const to = moves.length === 1 ? moves[0] : undefined;
    if (to !== undefined && activeTargetInput(to, true)?.widget !== undefined) {
      if (to.nodeId !== nodeId) continue;
      const inputKey = targetValueKey(to);
      if (inputKey !== input && Object.hasOwn(historicalViews, inputKey)) {
        migrationDisplacedState = true;
        dropInputViews.push(input);
      } else if (inputKey !== input)
        inputViewRewires.push({ fromInput: input, input: inputKey });
    } else {
      migrationDisplacedState = true;
      dropInputViews.push(input);
    }
  }

  // -- Net sink arrays: full replacements (move + drop in one pass) ----------
  const netSinks: { net: string; sinks: PortRef[] }[] = [];
  const netSinkEdits: { net: string; from: PortRef; to?: PortRef }[] = [];
  const touchedNets = new Set<string>([
    ...netSinkMoves.keys(),
    ...memberInputNetMoves.keys(),
  ]);
  for (const [input, netIds] of state.netsIn) {
    if (droppedSinkPorts.has(input))
      for (const id of netIds) touchedNets.add(id);
  }
  for (const netId of touchedNets) {
    const net = def.nets[netId];
    if (!net || dropNets.includes(netId)) continue;
    const moves = netSinkMoves.get(netId) ?? [];
    const sinks: PortRef[] = [];
    const edits: { net: string; from: PortRef; to?: PortRef }[] = [];
    for (const sink of net.sinks) {
      if (sink.node !== nodeId) {
        sinks.push(sink);
        continue;
      }
      const memberMove = memberInputNetMoves
        .get(netId)
        ?.find((move) => samePortRef(move.from, sink));
      if (memberMove !== undefined) {
        sinks.push(memberMove.to);
        edits.push({ net: netId, from: sink, to: memberMove.to });
        continue;
      }
      const move = moves.find((m) => m.fromPort === sink.port);
      if (move) {
        const to = {
          node: asNodeId(move.to.nodeId),
          port: asPortId(move.to.port),
        };
        sinks.push(to);
        edits.push({ net: netId, from: sink, to });
      } else if (!droppedSinkPorts.has(sink.port)) {
        sinks.push(sink);
        edits.push({ net: netId, from: sink, to: sink });
      } else edits.push({ net: netId, from: sink });
    }
    // Only record when something actually changed.
    const changed =
      sinks.length !== net.sinks.length ||
      sinks.some((s, i) => !samePortRef(s, net.sinks[i]!));
    if (changed) {
      netSinks.push({ net: netId, sinks });
      netSinkEdits.push(...edits);
    }
  }

  const archivedLinkIds = new Set<string>();
  const archivedNetIds = new Set<string>();
  if (
    rule.migration !== undefined &&
    (migrationEvidence || historicalViewInputs.length > 0)
  ) {
    for (const id of migrationInvalidTapLinks) archivedLinkIds.add(id);
    for (const input of rule.migration.historicalInputs) {
      for (const id of state.linksIn.get(input) ?? []) archivedLinkIds.add(id);
      for (const id of state.tapLinksOut.get(input) ?? [])
        archivedLinkIds.add(id);
      for (const id of state.netsIn.get(input) ?? []) archivedNetIds.add(id);
    }
    if (migrationUsedFallback) {
      for (const id of dropLinks) archivedLinkIds.add(id);
      for (const id of dropNets) archivedNetIds.add(id);
      for (const edit of netSinkEdits) {
        if (edit.to === undefined) archivedNetIds.add(edit.net);
      }
    }
  }
  const migrationArchive: JsonObject | undefined =
    rule.migration !== undefined &&
    (migrationEvidence || historicalViewInputs.length > 0)
      ? {
          version: 1,
          historicalInputs: [...rule.migration.historicalInputs],
          node: node as unknown as Json,
          links: Object.fromEntries(
            [...archivedLinkIds].map((id) => [id, def.links[id]!]),
          ) as unknown as Json,
          nets: Object.fromEntries(
            [...archivedNetIds].map((id) => [id, def.nets[id]!]),
          ) as unknown as Json,
          view: (document.view.graphs[graphId]?.nodes[nodeId] ??
            null) as unknown as Json,
          boundary: (def.boundary ?? null) as unknown as Json,
        }
      : undefined;
  const migrationInfo =
    errors.length === 0 &&
    migrationArchive !== undefined &&
    (migrationUsedFallback || migrationDisplacedState)
      ? [
          diag(
            "info",
            "replace.migration.archived",
            migrationUsedFallback
              ? `replace: migrated '${nodeId}' with the default case and archived unmatched historical state in node ext`
              : `replace: migrated '${nodeId}' and archived displaced historical state in node ext`,
          ),
        ]
      : [];
  const diagnostics = [...errors, ...warnings, ...migrationInfo];
  if (errors.length > 0) return { diagnostics };
  if (matched.warning)
    diagnostics.push({
      ...diag("warning", "replace.case.warning", matched.warning),
      refs: [{ graphId, nodeId }],
    });

  const createdNodes = [...helperTargets.entries()].map(([localId, helper]) => {
    const helperControllerValues = helperControllers.get(localId)!;
    const helperDynamicState = helperDynamic.get(localId)!;
    return {
      nodeId: helper.nodeId,
      localId,
      type: helper.type,
      values: helperValues.get(localId)!,
      ...(Object.keys(helperDynamicState).length > 0
        ? { dynamic: helperDynamicState }
        : {}),
      ...(Object.keys(helperControllerValues).length > 0
        ? { controllers: helperControllerValues }
        : {}),
    };
  });
  const hasTargetChoiceState =
    dynamicStatesHaveSelection(dynamic) ||
    [...helperDynamic.values()].some(dynamicStatesHaveSelection);
  const schemaHashes = new Map<NodeSchema, string>();
  const schemaHash = (schema: NodeSchema): string => {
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
    return hash;
  };
  const targetSchemaGuards = [
    ...(dynamicStatesHaveSelection(dynamic)
      ? [{ nodeId, type: target.type, schemaHash: schemaHash(target) }]
      : []),
    ...[...helperTargets.entries()].flatMap(([localId, helper]) =>
      dynamicStatesHaveSelection(helperDynamic.get(localId)!)
        ? [
            {
              nodeId: helper.nodeId,
              type: helper.type,
              schemaHash: schemaHash(helper.schema),
            },
          ]
        : [],
    ),
  ];

  return {
    plan: {
      graphId,
      nodeId,
      from: rule.from,
      to: matched.to,
      ...(rule.fromSignature !== undefined &&
      rule.fromVersion === undefined &&
      rule.cases.every((candidate) => candidate.to === rule.from) &&
      target.signature !== undefined &&
      target.signature !== rule.fromSignature
        ? { targetSignature: target.signature }
        : {}),
      ...(rule.note !== undefined ? { note: rule.note } : {}),
      caseIndex,
      values,
      ...(Object.keys(dynamic).length > 0 ? { dynamic } : {}),
      // Signed migrations and copied groups must not overwrite a later edit.
      ...(rule.fromSignature !== undefined ||
      [
        ...Object.values(matched.inputFamilies ?? {}),
        ...Object.values(matched.outputFamilies ?? {}),
      ].some((mapping) => mapping.kind === "copy")
        ? { sourceStateGuard: replacementSourceStateHash(def, node) }
        : {}),
      ...(hasTargetChoiceState ? { targetSchemaGuards } : {}),
      ...(Object.keys(controllers).length > 0 ? { controllers } : {}),
      ...(migrationArchive !== undefined ? { migrationArchive } : {}),
      ...(migrationUsedFallback ? { migrationFallback: true as const } : {}),
      inputRewires,
      ...(tapRewires.length > 0 ? { tapRewires } : {}),
      ...(inputViewRewires.length > 0 ? { inputViewRewires } : {}),
      ...(dropInputViews.length > 0 ? { dropInputViews } : {}),
      outputRewires,
      ...(tapGuards.length > 0 ? { tapGuards } : {}),
      ...(viewRewires.length > 0 ? { viewRewires } : {}),
      dropLinks,
      ...(describedDiscards.size > 0
        ? { describedDiscards: [...describedDiscards] }
        : {}),
      netSourceRewires,
      netSinks,
      ...(netSinkEdits.length > 0 ? { netSinkEdits } : {}),
      dropNets,
      ...(boundaryRewires.length > 0 ? { boundaryRewires } : {}),
      ...(boundaryGuard.length > 0 ? { boundaryGuard } : {}),
      ...(matched.nodes !== undefined || rule.migration !== undefined
        ? { createdNodes }
        : {}),
      ...(matched.links !== undefined ? { links: internalLinks } : {}),
    },
    diagnostics,
  };
}

/**
 * Compose selected rule hops against the evolving document, using the same
 * planner and command as the scan. Peer migrations can remove shared links
 * or nets and change archive evidence, so independently scanned plans cannot
 * be concatenated. Only selected hops run; newly created helper nodes are not
 * scanned. The final dispatch remains atomic and has one undo step.
 * Items without hops are ignored; a blocked item contributes its planned prefix.
 */
export function replacementInvocation(
  items: readonly ReplacementScanItem[],
  document: WorkflowDocument,
  resolve: ReplacementSchemaResolver,
  schemas: Iterable<NodeSchema> = [],
  actor?: string,
): CommandInvocation | undefined {
  const available = [...schemas];
  const nodeReplaceCommand = REPLACE_COMMANDS.find(
    (command) => command.id === "node.replace",
  )!;
  // Each scanned chain must still apply independently to the supplied source.
  // Recomposition must not turn stale reviewed evidence into fresh authority.
  for (const item of items) {
    if (item.status === "cycle") return undefined;
    let reviewed = document;
    for (const [index, hop] of item.hops.entries()) {
      const selected = planReplacement(
        reviewed,
        item.graphId,
        item.nodeId,
        hop.rule,
        resolve,
        available,
      );
      if (
        selected.plan === undefined ||
        canonicalJson(selected.plan as unknown as Json) !==
          canonicalJson(hop.plan as unknown as Json)
      )
        return undefined;
      // Only a later hop is planned against this hop's result; the composition below applies every hop.
      if (index === item.hops.length - 1) break;
      const tx = createTransactionBuilder(reviewed);
      const diagnostics = nodeReplaceCommand.run(
        reviewed,
        { plan: hop.plan } as unknown as Json,
        tx,
        {
          kind: "initial",
          schemaResolverFor: () =>
            Object.assign((type: string) => resolve(type, "target"), resolve),
        },
      );
      if (diagnostics.some((diagnostic) => diagnostic.severity === "error"))
        return undefined;
      reviewed = tx.result().doc;
    }
  }
  let scratch = document;
  const invocations: CommandInvocation[] = [];
  for (const item of items) {
    for (const hop of item.hops) {
      if (
        scratch.graphs[item.graphId]?.nodes[item.nodeId]?.type !== hop.plan.from
      )
        return undefined;
      const planned = planReplacementForCase(
        scratch,
        item.graphId,
        item.nodeId,
        ordinaryUnlessSameType(hop.rule),
        resolve,
        hop.plan.caseIndex,
        available,
      );
      if (planned.plan === undefined) return undefined;
      // Archive the originally reviewed source, but guard against the exact
      // intermediate state that this hop will see inside the atomic batch.
      const plan =
        hop.plan.migrationArchive !== undefined &&
        planned.plan.migrationArchive !== undefined
          ? {
              ...planned.plan,
              migrationArchive: hop.plan.migrationArchive,
              migrationGuard: planned.plan.migrationArchive,
            }
          : planned.plan;
      const params = { plan } as unknown as Json;
      const tx = createTransactionBuilder(scratch, actor);
      const diagnostics = nodeReplaceCommand.run(scratch, params, tx, {
        kind: "initial",
        schemaResolverFor: () =>
          Object.assign((type: string) => resolve(type, "target"), resolve),
      });
      if (diagnostics.some((diagnostic) => diagnostic.severity === "error"))
        return undefined;
      scratch = tx.result().doc;
      invocations.push({ command: "node.replace", params });
    }
  }
  if (invocations.length === 0) return undefined;
  if (invocations.length === 1)
    return { ...invocations[0]!, ...(actor === undefined ? {} : { actor }) };
  return {
    command: "batch",
    params: { invocations } as unknown as Json,
    ...(actor === undefined ? {} : { actor }),
  };
}
