/**
 * Deprecation + replacement rules (architecture section 2, extension API implementation): declarative,
 * serializable node-migration rules. A rule is DATA - a closed predicate and
 * transform vocabulary, never code - so rules ship inside schemas/packs, are
 * testable against golden corpora, and can never mutate a document outside
 * the command layer.
 *
 * Shape: one rule migrates one source node type. Its cases are evaluated
 * top-down against the source node's document state (connections + stored
 * values); the FIRST matching case wins. If no case matches, the source
 * node stays unchanged. "If an input is missing do X, otherwise Y" is
 * exactly one guard pair.
 *
 * The vocabulary is deliberately minimal and grows additively (like the
 * workflow format): merge/split widget transforms and programmatic migrators
 * are later additions, never reinterpretations of existing fields.
 */

import type { Json } from "../format/document.js";
import { ownJson } from "../format/json.js";
import { isReplacementJoins, type ReplacementJoin } from "./import-model.js";

// ---------------------------------------------------------------------------
// Predicates (closed, serializable - evaluated against document state)
// ---------------------------------------------------------------------------

export type ReplacementPredicate =
  /** Always true - an unconditional fallback uses this (or omits `when`). */
  | { readonly kind: "always" }
  /** A link or net sink targets this source input. */
  | { readonly kind: "inputConnected"; readonly input: string }
  /** A controller supplies this source input's runtime value. */
  | { readonly kind: "inputControlled"; readonly input: string }
  /** A known saved incoming source-output type is outside `types`; unknown never matches. */
  | {
      readonly kind: "inputTypeNotIn";
      readonly input: string;
      readonly types: readonly string[];
    }
  /** A link, net sink or exposed graph output consumes this source output. */
  | { readonly kind: "outputConnected"; readonly output: string }
  /** A stored value exists for this source input id. */
  | { readonly kind: "valuePresent"; readonly input: string }
  /** Stored value deep-equals `value` (absent key never matches). */
  | {
      readonly kind: "valueEquals";
      readonly input: string;
      readonly value: Json;
    }
  /** Some input `prefix + k` with `first <= k <= count` is not connected. */
  | {
      readonly kind: "indexedInputUnconnected";
      readonly prefix: string;
      readonly first: number;
      readonly countInput: string;
      readonly max: number;
      readonly defaultCount?: number;
    }
  | { readonly kind: "not"; readonly of: ReplacementPredicate }
  | { readonly kind: "all"; readonly of: readonly ReplacementPredicate[] }
  | { readonly kind: "any"; readonly of: readonly ReplacementPredicate[] };

// ---------------------------------------------------------------------------
// Value transforms (closed vocabulary)
// ---------------------------------------------------------------------------

export type ValueTransform =
  /** Enum option rename; a source value missing from the map is an ERROR. */
  | {
      readonly kind: "enumRename";
      readonly map: Readonly<Record<string, string>>;
    }
  /** Numeric `value * factor + offset`; a non-number source is an ERROR. */
  | {
      readonly kind: "scale";
      readonly factor: number;
      readonly offset?: number;
    }
  /** The member at `path` inside a stored object; a missing path leaves the target at its default. */
  | { readonly kind: "field"; readonly path: readonly string[] }
  /** Fixed text before a stored string; a non-string source is an ERROR. */
  | { readonly kind: "prefix"; readonly text: string };

// ---------------------------------------------------------------------------
// Mapping sources (what feeds one TARGET input)
// ---------------------------------------------------------------------------

export type MappingSource =
  /**
   * Move the incoming connection (if any) AND copy the stored value (if any)
   * from a source input. The workhorse mapping: byte-preserves whatever the
   * old node had.
   */
  | { readonly kind: "copy"; readonly input: string }
  /** Copy ONLY the stored value, optionally transformed. Never moves links. */
  | {
      readonly kind: "value";
      readonly input: string;
      readonly transform?: ValueTransform;
    }
  /** Move ONLY the incoming connection. Never copies values. */
  | { readonly kind: "link"; readonly input: string }
  /** Write a constant. */
  | { readonly kind: "constant"; readonly value: Json };

export interface InputFamilyMember {
  /** Exact persisted target member suffix. Array order is authored order. */
  readonly suffix: string;
  /** Target template-local input id -> ordinary static source mapping. */
  readonly inputs: Readonly<Record<string, MappingSource>>;
}

export type InputFamilyMapping =
  /** Copy source members in authored order, preserving suffixes by default. */
  | {
      readonly kind: "copy";
      readonly sourceFamily: string;
      /** Map authored source order to the target's canonical naming positions. */
      readonly memberIds?: "targetPositions";
      /** Full historical template, independent of the current source schema. */
      readonly sourceTemplate?: {
        readonly inputs: readonly string[];
      };
      /** Target template-local input id -> source template-local mapping. */
      readonly inputs: Readonly<Record<string, MappingSource>>;
    }
  /** Populate an ordered target family from ordinary static source inputs. */
  | { readonly kind: "members"; readonly members: readonly InputFamilyMember[] }
  /** Populate `count` numbered target members by copy from numbered source inputs. */
  | {
      readonly kind: "indexed";
      readonly memberPrefix: string;
      readonly memberFirst: number;
      readonly memberInput: string;
      readonly sourcePrefix: string;
      readonly sourceFirst: number;
      readonly count: number;
    }
  /**
   * One target member per item of the list stored in a static source input,
   * in list order. `member` names the template input that takes each item in
   * a group of records and is omitted in a group of values. Nothing stored is
   * an empty list; the group's minimum is filled with default members, and
   * items past its member limit are dropped with a warning.
   */
  | {
      readonly kind: "spread";
      readonly input: string;
      readonly member?: string;
    };

export interface OutputFamilyMember {
  /** Exact target member suffix. Array order is canonical member order. */
  readonly suffix: string;
  /** Ordinary static source output id. */
  readonly output: string;
}

export type OutputFamilyMapping =
  /** Preserve every source suffix and its authored order one-for-one. */
  | { readonly kind: "copy"; readonly sourceFamily: string }
  /** Populate an ordered target family from ordinary static source outputs. */
  | {
      readonly kind: "members";
      readonly members: readonly OutputFamilyMember[];
    };

export interface ReplacementNode {
  readonly type: string;
  /** Constant helper values, merged over schema defaults at plan time. */
  readonly values?: Readonly<Record<string, Json>>;
}

export interface ReplacementLink {
  /** Output address: `port` for the primary, `localId:port` for a helper. */
  readonly from: string;
  /** Input address: `port` for the primary, `localId:port` for a helper. */
  readonly to: string;
}

// ---------------------------------------------------------------------------
// Rule
// ---------------------------------------------------------------------------

/** Bounded fold of source prefix_1..prefix_N into a chain of target groups. */
export interface IndexedInputChain {
  readonly countInput: string;
  readonly minCount: number;
  readonly maxCount: number;
  readonly sourcePrefix: string;
  readonly targetFamily: string;
  readonly targetMember: string;
  readonly memberPrefix: string;
  readonly capacity: number;
}

export interface ReplacementNotice {
  readonly when: ReplacementPredicate;
  readonly text: string;
  readonly inputs?: readonly string[];
}

export interface DiscardInputRange {
  readonly prefix: string;
  readonly first: number;
  readonly last: number;
}

export interface ReplacementCase {
  /** Guard; omitted means 'always'. First matching case wins. */
  readonly when?: ReplacementPredicate;
  /** A loss the matched replacement must show without blocking execution. */
  readonly warning?: string;
  /** Discarded inputs explained by the warning; omitted means none. */
  readonly warningInputs?: readonly string[];
  /** Conditional loss notices combined in list order when this case matches. */
  readonly notices?: readonly ReplacementNotice[];
  /** Exact source pass-through outputs not produced by the target. */
  readonly joins?: readonly ReplacementJoin[];
  /** Source connections intentionally ignored by this case; still shown for review. */
  readonly discardInputs?: readonly string[];
  /** Inclusive indexed ranges `prefix + first` .. `prefix + last` of discarded inputs. */
  readonly discardInputRanges?: readonly DiscardInputRange[];
  /** Target node type. */
  readonly to: string;
  /** Helper nodes keyed by case-local structural id. */
  readonly nodes?: Readonly<Record<string, ReplacementNode>>;
  /** Literal DynamicCombo options and DynamicSlot variants by `[helperId:]construct.path`. */
  readonly slotVariants?: Readonly<Record<string, string>>;
  /**
   * TARGET input id -> mapping source. Unmapped target inputs get the target
   * schema's declared defaults (written explicitly - reproducibility).
   */
  readonly inputs?: Readonly<Record<string, MappingSource>>;
  /** Top-level dynamic input families addressed as `family` or `helperId:family`. */
  readonly inputFamilies?: Readonly<Record<string, InputFamilyMapping>>;
  /** Acyclic internal wiring among the primary and helper nodes. */
  readonly links?: readonly ReplacementLink[];
  /**
   * TARGET output id -> SOURCE output id. Downstream links/nets on a mapped
   * source output move to the target output id. A source output referenced
   * by two entries is an ERROR (fan-in would duplicate links); a source
   * output with links that no entry consumes is a WARNING (dropped
   * connections force review).
   */
  readonly outputs?: Readonly<Record<string, string>>;
  /** Top-level count-bound output families on the primary target node. */
  readonly outputFamilies?: Readonly<Record<string, OutputFamilyMapping>>;
  readonly indexedInputs?: IndexedInputChain;
}

export interface ReplacementRule {
  /** Source node type this rule migrates away from. */
  readonly from: string;
  /** Native document identity recorded before the source node was retired. */
  readonly fromSignature?: string;
  /** Litegraph node properties.ver, not the publishing pack's version. */
  readonly fromVersion?: string;
  /** Human note surfaced in diagnostics/review ('renamed in v0.4'). */
  readonly note?: string;
  /** Import-only schema-wire rows in the source's original conditional order. */
  readonly sourceBody?: readonly Json[];
  /**
   * Historical inputs: source inputs that no installed schema declares. On a
   * rule whose cases keep the node type they are retired input or
   * dynamic-choice paths, and the rule is a one-shot migration. On a rule that
   * changes the type they are the inputs of the node it replaces, in that
   * node's declared order, so an importer can read a saved node of a type
   * nothing installed describes.
   */
  readonly migration?: {
    readonly historicalInputs: readonly string[];
  };
  /** Evaluated top-down; no matching case leaves the source unchanged. */
  readonly cases: readonly ReplacementCase[];
}

/** A rule whose historical inputs are retired paths of the type it keeps. */
export const isSameTypeMigration = (rule: ReplacementRule): boolean =>
  rule.migration !== undefined &&
  rule.cases.every((candidate) => candidate.to === rule.from);

/** Layer precedence for rule lookup: schema-shipped beats pack beats core. */
export type RuleLayer = "schema" | "pack" | "core";

// ---------------------------------------------------------------------------
// Shape validation (rules arrive as Json from packs/schemas)
// ---------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const SAVED_SOURCE_OUTPUT_TYPE_EXT_KEY = "importer.sourceOutputType";

export const isConcreteTypeId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !/[*,\s]/u.test(value);

const hasExactKeys = (
  v: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const expected = new Set(keys);
  return (
    Object.keys(v).length === expected.size &&
    Object.keys(v).every((key) => expected.has(key))
  );
};

const isPredicate = (v: unknown): v is ReplacementPredicate => {
  if (!isObj(v)) return false;
  switch (v.kind) {
    case "always":
      return true;
    case "inputConnected":
    case "inputControlled":
    case "valuePresent":
      return typeof v.input === "string" && v.input.length > 0;
    case "inputTypeNotIn":
      return (
        typeof v.input === "string" &&
        v.input.length > 0 &&
        Array.isArray(v.types) &&
        v.types.length > 0 &&
        v.types.every(isConcreteTypeId)
      );
    case "outputConnected":
      return typeof v.output === "string" && v.output.length > 0;
    case "valueEquals":
      return typeof v.input === "string" && v.input.length > 0 && "value" in v;
    case "indexedInputUnconnected":
      return (
        (v.defaultCount === undefined
          ? hasExactKeys(v, ["kind", "prefix", "first", "countInput", "max"])
          : hasExactKeys(v, [
              "kind",
              "prefix",
              "first",
              "countInput",
              "max",
              "defaultCount",
            ])) &&
        typeof v.prefix === "string" &&
        STRUCTURAL_ID.test(v.prefix) &&
        typeof v.countInput === "string" &&
        v.countInput.length > 0 &&
        typeof v.first === "number" &&
        Number.isInteger(v.first) &&
        v.first >= 1 &&
        typeof v.max === "number" &&
        Number.isInteger(v.max) &&
        v.max >= v.first &&
        v.max <= 10000 &&
        (v.defaultCount === undefined ||
          (typeof v.defaultCount === "number" &&
            Number.isInteger(v.defaultCount)))
      );
    case "not":
      return isPredicate(v.of);
    case "all":
    case "any":
      return Array.isArray(v.of) && v.of.every(isPredicate);
    default:
      return false;
  }
};

const isTransform = (v: unknown): v is ValueTransform => {
  if (!isObj(v)) return false;
  if (v.kind === "prefix") return typeof v.text === "string";
  if (v.kind === "enumRename")
    return (
      isObj(v.map) && Object.values(v.map).every((x) => typeof x === "string")
    );
  if (v.kind === "scale")
    return (
      typeof v.factor === "number" &&
      (v.offset === undefined || typeof v.offset === "number")
    );
  if (v.kind === "field")
    return (
      Array.isArray(v.path) &&
      v.path.length > 0 &&
      v.path.every((key) => typeof key === "string" && key.length > 0)
    );
  return false;
};

const isMapping = (v: unknown): v is MappingSource => {
  if (!isObj(v)) return false;
  switch (v.kind) {
    case "copy":
    case "link":
      return typeof v.input === "string" && v.input.length > 0;
    case "value":
      return (
        typeof v.input === "string" &&
        v.input.length > 0 &&
        (v.transform === undefined || isTransform(v.transform))
      );
    case "constant":
      return "value" in v;
    default:
      return false;
  }
};

const STRUCTURAL_ID = /^[A-Za-z0-9_-]+$/;
const isDynamicPath = (value: string): boolean =>
  value.split(".").every((segment) => STRUCTURAL_ID.test(segment));

export const expandInputFamilyMembers = (
  mapping: Extract<
    InputFamilyMapping,
    { readonly kind: "members" | "indexed" }
  >,
): readonly InputFamilyMember[] =>
  mapping.kind === "members"
    ? mapping.members
    : Array.from({ length: mapping.count }, (_, index) => ({
        suffix: `${mapping.memberPrefix}${mapping.memberFirst + index}`,
        inputs: {
          [mapping.memberInput]: {
            kind: "copy" as const,
            input: `${mapping.sourcePrefix}${mapping.sourceFirst + index}`,
          },
        },
      }));

export const expandDiscardInputs = (
  candidate: Pick<ReplacementCase, "discardInputs" | "discardInputRanges">,
): readonly string[] => {
  if (
    candidate.discardInputRanges === undefined ||
    candidate.discardInputRanges.length === 0
  ) {
    return candidate.discardInputs ?? [];
  }
  const expanded = [...(candidate.discardInputs ?? [])];
  for (const range of candidate.discardInputRanges) {
    for (let index = range.first; index <= range.last; index++) {
      expanded.push(`${range.prefix}${index}`);
    }
  }
  return expanded;
};

const isInputFamilyMapping = (v: unknown): v is InputFamilyMapping => {
  if (!isObj(v)) return false;
  if (v.kind === "copy") {
    if (v.sourceTemplate !== undefined) {
      const template = v.sourceTemplate;
      if (
        !isObj(template) ||
        Object.keys(template).some((key) => key !== "inputs") ||
        !Array.isArray(template.inputs) ||
        template.inputs.length === 0 ||
        template.inputs.some(
          (id) => typeof id !== "string" || !STRUCTURAL_ID.test(id),
        ) ||
        new Set(template.inputs).size !== template.inputs.length ||
        !isObj(v.inputs)
      )
        return false;
      const inputs = template.inputs;
      if (
        Object.values(v.inputs).some(
          (mapping) =>
            !isMapping(mapping) ||
            (mapping.kind !== "constant" && !inputs.includes(mapping.input)),
        )
      )
        return false;
    }
    return (
      typeof v.sourceFamily === "string" &&
      STRUCTURAL_ID.test(v.sourceFamily) &&
      (v.memberIds === undefined || v.memberIds === "targetPositions") &&
      isObj(v.inputs) &&
      Object.keys(v.inputs).length > 0 &&
      Object.entries(v.inputs).every(
        ([id, mapping]) => STRUCTURAL_ID.test(id) && isMapping(mapping),
      )
    );
  }
  if (v.kind === "members") {
    if (v.memberIds !== undefined || v.sourceTemplate !== undefined)
      return false;
    if (!Array.isArray(v.members) || v.members.length === 0) return false;
    const suffixes = new Set<string>();
    for (const member of v.members) {
      if (
        !isObj(member) ||
        typeof member.suffix !== "string" ||
        !STRUCTURAL_ID.test(member.suffix)
      )
        return false;
      if (suffixes.has(member.suffix) || !isObj(member.inputs)) return false;
      suffixes.add(member.suffix);
      if (
        !Object.entries(member.inputs).every(
          ([id, mapping]) => STRUCTURAL_ID.test(id) && isMapping(mapping),
        )
      )
        return false;
    }
    return true;
  }
  if (v.kind === "spread") {
    return (
      (v.member === undefined
        ? hasExactKeys(v, ["kind", "input"])
        : hasExactKeys(v, ["kind", "input", "member"])) &&
      typeof v.input === "string" &&
      STRUCTURAL_ID.test(v.input) &&
      (v.member === undefined ||
        (typeof v.member === "string" && STRUCTURAL_ID.test(v.member)))
    );
  }
  if (v.kind === "indexed") {
    return (
      hasExactKeys(v, [
        "kind",
        "memberPrefix",
        "memberFirst",
        "memberInput",
        "sourcePrefix",
        "sourceFirst",
        "count",
      ]) &&
      typeof v.memberPrefix === "string" &&
      (v.memberPrefix === "" || STRUCTURAL_ID.test(v.memberPrefix)) &&
      typeof v.memberFirst === "number" &&
      Number.isInteger(v.memberFirst) &&
      v.memberFirst >= 0 &&
      STRUCTURAL_ID.test(`${v.memberPrefix}${v.memberFirst}`) &&
      typeof v.memberInput === "string" &&
      STRUCTURAL_ID.test(v.memberInput) &&
      typeof v.sourcePrefix === "string" &&
      STRUCTURAL_ID.test(v.sourcePrefix) &&
      typeof v.sourceFirst === "number" &&
      Number.isInteger(v.sourceFirst) &&
      v.sourceFirst >= 0 &&
      typeof v.count === "number" &&
      Number.isInteger(v.count) &&
      v.count >= 1 &&
      v.count <= 10000
    );
  }
  return false;
};

const isOutputFamilyMapping = (v: unknown): v is OutputFamilyMapping => {
  if (!isObj(v)) return false;
  if (v.kind === "copy") {
    return (
      hasExactKeys(v, ["kind", "sourceFamily"]) &&
      typeof v.sourceFamily === "string" &&
      STRUCTURAL_ID.test(v.sourceFamily)
    );
  }
  if (v.kind === "members") {
    if (
      !hasExactKeys(v, ["kind", "members"]) ||
      !Array.isArray(v.members) ||
      v.members.length === 0
    )
      return false;
    const suffixes = new Set<string>();
    for (const member of v.members) {
      if (
        !isObj(member) ||
        !hasExactKeys(member, ["suffix", "output"]) ||
        typeof member.suffix !== "string" ||
        !STRUCTURAL_ID.test(member.suffix) ||
        typeof member.output !== "string" ||
        !STRUCTURAL_ID.test(member.output) ||
        suffixes.has(member.suffix)
      )
        return false;
      suffixes.add(member.suffix);
    }
    return true;
  }
  return false;
};

const addressLocalId = (
  address: string,
  localIds: ReadonlySet<string>,
  helpersEnabled: boolean,
): string | null | undefined => {
  if (!helpersEnabled) return address.length > 0 ? null : undefined;
  const parts = address.split(":");
  if (parts.length === 1) return parts[0]!.length > 0 ? null : undefined;
  if (
    parts.length !== 2 ||
    parts[0]!.length === 0 ||
    parts[1]!.length === 0 ||
    !STRUCTURAL_ID.test(parts[0]!) ||
    !localIds.has(parts[0]!)
  )
    return undefined;
  return parts[0]!;
};

const isSlotVariantAddress = (
  address: string,
  localIds: ReadonlySet<string>,
  helpersEnabled: boolean,
): boolean => {
  const parts = address.split(":");
  let path: string;
  if (parts.length === 1) path = parts[0]!;
  else if (
    helpersEnabled &&
    parts.length === 2 &&
    STRUCTURAL_ID.test(parts[0]!) &&
    localIds.has(parts[0]!)
  )
    path = parts[1]!;
  else return false;
  return path.split(".").every((segment) => STRUCTURAL_ID.test(segment));
};

const isFamilyAddress = (
  address: string,
  localIds: ReadonlySet<string>,
  helpersEnabled: boolean,
): boolean => {
  const parts = address.split(":");
  if (parts.length === 1) return STRUCTURAL_ID.test(parts[0]!);
  return (
    helpersEnabled &&
    parts.length === 2 &&
    STRUCTURAL_ID.test(parts[0]!) &&
    localIds.has(parts[0]!) &&
    STRUCTURAL_ID.test(parts[1]!)
  );
};

const isReplacementNode = (v: unknown): v is ReplacementNode =>
  isObj(v) &&
  typeof v.type === "string" &&
  v.type.length > 0 &&
  (v.values === undefined ||
    (isObj(v.values) && ownJson(v.values, { undefinedProps: "reject" }).ok));

const isReplacementLink = (v: unknown): v is ReplacementLink =>
  isObj(v) && typeof v.from === "string" && typeof v.to === "string";

const isIndexedInputChain = (v: unknown): v is IndexedInputChain =>
  isObj(v) &&
  hasExactKeys(v, [
    "countInput",
    "minCount",
    "maxCount",
    "sourcePrefix",
    "targetFamily",
    "targetMember",
    "memberPrefix",
    "capacity",
  ]) &&
  [
    "countInput",
    "sourcePrefix",
    "targetFamily",
    "targetMember",
    "memberPrefix",
  ].every((key) => typeof v[key] === "string" && STRUCTURAL_ID.test(v[key])) &&
  typeof v.minCount === "number" &&
  Number.isInteger(v.minCount) &&
  typeof v.maxCount === "number" &&
  Number.isInteger(v.maxCount) &&
  v.minCount >= 2 &&
  v.maxCount >= v.minCount &&
  v.maxCount <= 1000 &&
  typeof v.capacity === "number" &&
  Number.isInteger(v.capacity) &&
  v.capacity >= 2 &&
  v.capacity <= 512;

const isDiscardInputRange = (v: unknown): v is DiscardInputRange =>
  isObj(v) &&
  hasExactKeys(v, ["prefix", "first", "last"]) &&
  typeof v.prefix === "string" &&
  STRUCTURAL_ID.test(v.prefix) &&
  typeof v.first === "number" &&
  Number.isInteger(v.first) &&
  v.first >= 0 &&
  typeof v.last === "number" &&
  Number.isInteger(v.last) &&
  v.last >= v.first &&
  v.last - v.first <= 10000;

const isReplacementNotice = (
  v: unknown,
  discardedSet: ReadonlySet<string>,
): v is ReplacementNotice =>
  isObj(v) &&
  (v.inputs === undefined
    ? hasExactKeys(v, ["when", "text"])
    : hasExactKeys(v, ["when", "text", "inputs"])) &&
  isPredicate(v.when) &&
  typeof v.text === "string" &&
  v.text.length > 0 &&
  (v.inputs === undefined ||
    (Array.isArray(v.inputs) &&
      v.inputs.every(
        (id) =>
          typeof id === "string" &&
          id.split(".").every((part) => STRUCTURAL_ID.test(part)) &&
          discardedSet.has(id),
      ) &&
      new Set(v.inputs).size === v.inputs.length));

const isCase = (v: unknown): v is ReplacementCase => {
  if (!isObj(v)) return false;
  const allowed = new Set([
    "when",
    "warning",
    "warningInputs",
    "notices",
    "joins",
    "discardInputs",
    "discardInputRanges",
    "to",
    "nodes",
    "slotVariants",
    "inputs",
    "inputFamilies",
    "links",
    "outputs",
    "outputFamilies",
    "indexedInputs",
  ]);
  if (Object.keys(v).some((key) => !allowed.has(key))) return false;
  if (
    v.indexedInputs !== undefined &&
    (!isIndexedInputChain(v.indexedInputs) ||
      ["nodes", "links", "inputFamilies", "outputFamilies", "joins"].some(
        (key) => v[key] !== undefined,
      ) ||
      !isObj(v.outputs) ||
      Object.keys(v.outputs).length !== 1 ||
      !STRUCTURAL_ID.test(Object.keys(v.outputs)[0]!))
  )
    return false;
  if (typeof v.to !== "string" || v.to.length === 0) return false;
  if (v.when !== undefined && !isPredicate(v.when)) return false;
  if (v.warning !== undefined && typeof v.warning !== "string") return false;
  if (v.joins !== undefined && !isReplacementJoins(v.joins)) return false;
  if (
    v.discardInputs !== undefined &&
    !(
      Array.isArray(v.discardInputs) &&
      v.discardInputs.every(
        (id) =>
          typeof id === "string" &&
          id.split(".").every((part) => STRUCTURAL_ID.test(part)),
      ) &&
      new Set(v.discardInputs).size === v.discardInputs.length
    )
  )
    return false;
  if (
    v.discardInputRanges !== undefined &&
    !(
      Array.isArray(v.discardInputRanges) &&
      v.discardInputRanges.every(isDiscardInputRange)
    )
  )
    return false;
  const allDiscards = expandDiscardInputs({
    ...(v.discardInputs !== undefined
      ? { discardInputs: v.discardInputs as readonly string[] }
      : {}),
    ...(v.discardInputRanges !== undefined
      ? {
          discardInputRanges:
            v.discardInputRanges as readonly DiscardInputRange[],
        }
      : {}),
  });
  const discardedSet = new Set(allDiscards);
  if (discardedSet.size !== allDiscards.length) return false;
  if (
    v.warningInputs !== undefined &&
    !(
      Array.isArray(v.warningInputs) &&
      v.warningInputs.every(
        (id) => typeof id === "string" && discardedSet.has(id),
      ) &&
      new Set(v.warningInputs).size === v.warningInputs.length
    )
  )
    return false;
  if (
    v.notices !== undefined &&
    !(
      Array.isArray(v.notices) &&
      v.notices.every((notice) => isReplacementNotice(notice, discardedSet))
    )
  )
    return false;
  if (
    v.nodes !== undefined &&
    !(
      isObj(v.nodes) &&
      Object.entries(v.nodes).every(
        ([id, node]) => STRUCTURAL_ID.test(id) && isReplacementNode(node),
      )
    )
  )
    return false;
  const localIds = new Set(
    Object.keys((v.nodes as Record<string, unknown> | undefined) ?? {}),
  );
  const helpersEnabled = v.nodes !== undefined;
  if (
    v.slotVariants !== undefined &&
    !(
      isObj(v.slotVariants) &&
      Object.keys(v.slotVariants).length > 0 &&
      Object.entries(v.slotVariants).every(
        ([address, choice]) =>
          isSlotVariantAddress(address, localIds, helpersEnabled) &&
          typeof choice === "string" &&
          choice.length > 0,
      )
    )
  )
    return false;
  if (
    v.inputs !== undefined &&
    !(isObj(v.inputs) && Object.values(v.inputs).every(isMapping))
  )
    return false;
  if (
    v.inputs !== undefined &&
    Object.values(v.inputs as Readonly<Record<string, MappingSource>>).some(
      (mapping) =>
        (mapping.kind === "copy" || mapping.kind === "link") &&
        discardedSet.has(mapping.input),
    )
  )
    return false;
  if (
    v.inputFamilies !== undefined &&
    !(
      isObj(v.inputFamilies) &&
      Object.entries(v.inputFamilies).every(
        ([family, mapping]) =>
          isFamilyAddress(family, localIds, helpersEnabled) &&
          isInputFamilyMapping(mapping) &&
          ((mapping.kind !== "members" && mapping.kind !== "indexed") ||
            !expandInputFamilyMembers(mapping).some((member) =>
              Object.values(member.inputs).some(
                (source) =>
                  (source.kind === "copy" || source.kind === "link") &&
                  discardedSet.has(source.input),
              ),
            )),
      )
    )
  )
    return false;
  if (
    v.inputs !== undefined &&
    Object.keys(v.inputs as Record<string, unknown>).some(
      (address) =>
        addressLocalId(address, localIds, helpersEnabled) === undefined,
    )
  )
    return false;
  if (
    v.links !== undefined &&
    !(Array.isArray(v.links) && v.links.every(isReplacementLink))
  )
    return false;
  const links = (v.links ?? []) as readonly ReplacementLink[];
  if (
    links.some(
      (link) =>
        addressLocalId(link.from, localIds, helpersEnabled) === undefined ||
        addressLocalId(link.to, localIds, helpersEnabled) === undefined,
    )
  )
    return false;
  if (
    v.outputs !== undefined &&
    !(
      isObj(v.outputs) &&
      Object.values(v.outputs).every((x) => typeof x === "string")
    )
  )
    return false;
  if (
    v.outputs !== undefined &&
    Object.keys(v.outputs as Record<string, unknown>).some(
      (address) =>
        addressLocalId(address, localIds, helpersEnabled) === undefined,
    )
  )
    return false;
  if (
    v.outputFamilies !== undefined &&
    !(
      isObj(v.outputFamilies) &&
      Object.entries(v.outputFamilies).every(
        ([family, mapping]) =>
          STRUCTURAL_ID.test(family) && isOutputFamilyMapping(mapping),
      )
    )
  )
    return false;

  // One feeder per target input, across both source mappings and internal links.
  const fed = new Set(
    Object.keys((v.inputs as Record<string, unknown> | undefined) ?? {}),
  );
  for (const link of links) {
    if (fed.has(link.to)) return false;
    fed.add(link.to);
  }
  // Existing output fan-in rule: a source output is consumed at most once.
  const sourceOutputs = new Set<string>();
  for (const sourceOutput of Object.values(
    (v.outputs as Record<string, string> | undefined) ?? {},
  )) {
    if (sourceOutputs.has(sourceOutput)) return false;
    sourceOutputs.add(sourceOutput);
  }
  const sourceFamilies = new Set<string>();
  for (const join of (v.joins ?? []) as readonly ReplacementJoin[]) {
    if (sourceOutputs.has(join.output)) return false;
    sourceOutputs.add(join.output);
  }
  for (const family of Object.values(
    (v.outputFamilies as Record<string, OutputFamilyMapping> | undefined) ?? {},
  )) {
    if (family.kind === "copy") {
      if (sourceFamilies.has(family.sourceFamily)) return false;
      sourceFamilies.add(family.sourceFamily);
      continue;
    }
    for (const member of family.members) {
      if (sourceOutputs.has(member.output)) return false;
      sourceOutputs.add(member.output);
    }
  }

  // Internal node-level graph must be acyclic. Primary is represented by ''.
  const edges = new Map<string, Set<string>>();
  for (const link of links) {
    const from = addressLocalId(link.from, localIds, helpersEnabled) ?? "";
    const to = addressLocalId(link.to, localIds, helpersEnabled) ?? "";
    const outgoing = edges.get(from);
    if (outgoing) outgoing.add(to);
    else edges.set(from, new Set([to]));
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cyclic = (node: string): boolean => {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const next of edges.get(node) ?? []) if (cyclic(next)) return true;
    visiting.delete(node);
    visited.add(node);
    return false;
  };
  for (const node of ["", ...localIds]) if (cyclic(node)) return false;
  return true;
};

/** Structural validation of a rule that arrived as Json. */
export const isReplacementRule = (v: unknown): v is ReplacementRule => {
  if (!isObj(v)) return false;
  if ("kind" in v) return false;
  if (typeof v.from !== "string" || v.from.length === 0) return false;
  for (const field of ["fromSignature", "fromVersion"]) {
    if (
      v[field] !== undefined &&
      (typeof v[field] !== "string" || v[field].length === 0)
    )
      return false;
  }
  if (v.note !== undefined && typeof v.note !== "string") return false;
  if (
    v.sourceBody !== undefined &&
    (!Array.isArray(v.sourceBody) || !ownJson(v.sourceBody).ok)
  )
    return false;
  if (v.migration !== undefined) {
    if (!isObj(v.migration) || !hasExactKeys(v.migration, ["historicalInputs"]))
      return false;
    const historicalInputs = v.migration.historicalInputs;
    if (
      !Array.isArray(historicalInputs) ||
      historicalInputs.length === 0 ||
      historicalInputs.some(
        (input) => typeof input !== "string" || !isDynamicPath(input),
      ) ||
      new Set(historicalInputs).size !== historicalInputs.length
    )
      return false;
  }
  return Array.isArray(v.cases) && v.cases.length > 0 && v.cases.every(isCase);
};
