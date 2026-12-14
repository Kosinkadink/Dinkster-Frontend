/**
 * Interface elaboration: the node body tree, read against one node's
 * document state, becomes the node's effective ordered interface.
 *
 * A pure function from (NodeSchema, stored values and dynamic state, link
 * existence) to the rows the node has now. It follows the engine's flattening
 * (dinkster_schema.flatten): a member's rows are `<group>.<key>.<row>` in a
 * group of records and `<group>.<key>` in a group of values; a choice's rows
 * are `<choice>.<row>`, with the option key left out of the path. That
 * flattened id is the document identity (value key, link port) and the name
 * the run receives, so nothing is renamed between editing and running.
 *
 * Load-bearing invariant (the anti-oscillation DAG): elaboration reads only
 * the schema, stored values and dynamic state, and link EXISTENCE. Solved
 * types never feed back into which rows exist.
 *
 * Rows are emitted in the order the body declares them, which is the order
 * the node draws them; the engine sorts a scope's rows by id for the run,
 * which changes no id.
 *
 * Dynamic state is keyed by flattened path: a group's member keys in order
 * (`members`), the counter that keeps a key from being used twice (`seq`),
 * labels the user typed (`memberLabels`), and the key a choice or a type
 * choice stores (`selected`).
 */

import { diag, type Diagnostic, type DiagnosticRef } from "../diagnostics.js";
import {
  boundaryItems,
  type DynamicPortState,
  type GraphDef,
  type Json,
  type NodeData,
  type WorkflowDocument,
} from "../format/document.js";
import {
  outerConstructAddress,
  projectConstructs,
} from "../compile/crossing.js";
import { activeLocale, t } from "../i18n/index.js";
import { isUncountedCheck, noteWork, uncounted } from "../work-counts.js";
import { oncePerGraph } from "../once-per-graph.js";
import { formatReadOnlyValue } from "../value-display.js";
import {
  asPortId,
  isExactWidgetTapRef,
  isPortEndpoint,
  portAddressKey,
  type DynamicMemberId,
  type NodeId,
} from "../ids.js";
import {
  Formula,
  FormulaRefused,
  UNKNOWN,
  type FormulaNameKind,
  type FormulaScope,
  type FormulaTableValue,
  type FormulaValue,
  type FormulaValues,
  type Unknown,
} from "../mirror/formula.js";
import { primitiveBaseDeclarationOf } from "../primitive.js";
import {
  applyUse,
  choiceScopeRows,
  formulaTablesOf,
  framesNamesOf,
  hasRequiredRow,
  isRowId,
  keyPosition,
  memberKeyAt,
  memberLimitOf,
  memberRowsOf,
  optionRows,
  scopeNamesOf,
  type ScopeNames,
} from "./body.js";
import type {
  BodyRow,
  ButtonSpec,
  ChoiceSpec,
  DescribedSpec,
  FormulaSpec,
  Formulated,
  GroupSpec,
  InputSpec,
  LookedNumberField,
  LookedWidgetField,
  LookupSpec,
  NoteSpec,
  NodeSchema,
  NodeSelectorSpec,
  OptionRow,
  OuterName,
  OuterScope,
  OuterSource,
  OutputSpec,
  RecordField,
  SectionSpec,
  TypeChoiceSpec,
  TypeExpr,
  UpstreamSetting,
  UseSpec,
  WidgetSpec,
} from "./model.js";
import {
  assetMultiSelect,
  canonicalTypeIdOf,
  isAssetWidgetInput,
  isFormulaSpec,
  isLookupSpec,
  isNumberWidget,
  isUpstreamSpec,
  scopeRowsOf,
} from "./model.js";
import { typeExprFromDinksterWire } from "./dinkster-wire.js";
import { recordFieldTypeFits } from "./type-relations.js";
import { recordTypeLabel } from "./type-presentation.js";
import {
  isAssetRefValue,
  primitiveWidgetFor,
  readWhenUnset,
  sentSpecOf,
  sentWhenUnset,
} from "./widget-defaults.js";
import {
  normalizeComboOption,
  normalizedComboOptions,
} from "./combo-options.js";
import {
  isCanonicalUnsafeInteger,
  numericStepConstraints,
  OFFSET_UNKNOWN,
} from "./numeric-step.js";

// ---------------------------------------------------------------------------
// Connectivity facts (structural link presence - built once per graph)
// ---------------------------------------------------------------------------

/**
 * Structural connection facts for ONE node: "does a link or net endpoint
 * attach to this producer/consumer address?". Output queries without a kind
 * include ordinary outputs and widget taps. Link EXISTENCE
 * only - whether the chain is driven or type-compatible is irrelevant here
 * by design.
 */
export interface Connectivity {
  isInputConnected(port: string): boolean;
  isOutputConnected(port: string, kind?: "port" | "tap"): boolean;
  /** A wire from this input's value, distinct from a same-named output. */
  isWidgetTapConnected?(port: string): boolean;
  /** A definition input binding occupies a growing member even before a use is wired. */
  isInputBound?(port: string): boolean;
  /** Enumerable document input ports with a link or net endpoint. */
  inputPorts?(): readonly string[];
  /** Enumerable producer ports (outputs and widget taps) with a link or net endpoint. */
  outputPorts?(): readonly string[];
}

export const EMPTY_CONNECTIVITY: Connectivity = {
  isInputConnected: () => false,
  isOutputConnected: () => false,
};

/**
 * Build per-node connectivity for a graph definition in one pass over links
 * and nets. Returns an accessor; nodes with no attachments share a constant.
 */
export const buildGraphConnectivity: (
  def: GraphDef,
) => (node: NodeId) => Connectivity = oncePerGraph(
  connectedPortsOf,
  connectivityOf,
);

interface ConnectedPorts {
  readonly inputs: ReadonlyMap<NodeId, ReadonlySet<string>>;
  readonly boundInputs: ReadonlyMap<NodeId, ReadonlySet<string>>;
  readonly outputs: ReadonlyMap<NodeId, ReadonlySet<string>>;
  readonly inputPorts: ReadonlyMap<NodeId, ReadonlySet<string>>;
}

const producerKey = (kind: "port" | "tap", port: string): string =>
  JSON.stringify([kind, port]);

function connectedPortsOf(def: GraphDef): ConnectedPorts {
  const inputs = new Map<NodeId, Set<string>>();
  const boundInputs = new Map<NodeId, Set<string>>();
  const outputs = new Map<NodeId, Set<string>>();
  const inputPorts = new Map<NodeId, Set<string>>();
  const add = (
    map: Map<NodeId, Set<string>>,
    node: NodeId,
    key: string,
  ): void => {
    let set = map.get(node);
    if (!set) map.set(node, (set = new Set()));
    set.add(key);
  };
  for (const link of Object.values(def.links)) {
    if (isPortEndpoint(link.from))
      add(outputs, link.from.node, producerKey("port", link.from.port));
    else if (
      isExactWidgetTapRef(link.from) &&
      def.nodes[link.from.node] !== undefined
    )
      add(outputs, link.from.node, producerKey("tap", link.from.tap));
    if (isPortEndpoint(link.to)) {
      add(inputs, link.to.node, portAddressKey(link.to.port));
      add(inputPorts, link.to.node, link.to.port);
    }
  }
  for (const net of Object.values(def.nets)) {
    add(outputs, net.source.node, producerKey("port", net.source.port));
    for (const sink of net.sinks) {
      add(inputs, sink.node, portAddressKey(sink.port));
      add(inputPorts, sink.node, sink.port);
    }
  }
  for (const item of boundaryItems(def.boundary, "inputs")) {
    if (item.promoted === true) continue;
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind !== "port") continue;
      add(boundInputs, binding.node, binding.port);
    }
  }
  for (const item of boundaryItems(def.boundary, "outputs")) {
    if (item.binds.kind === "port")
      add(outputs, item.binds.node, producerKey("port", item.binds.port));
    else if (item.binds.kind === "widgetTap")
      add(outputs, item.binds.node, producerKey("tap", item.binds.tap));
  }
  return { inputs, boundInputs, outputs, inputPorts };
}

function connectivityOf({
  inputs,
  boundInputs,
  outputs,
  inputPorts,
}: ConnectedPorts): (node: NodeId) => Connectivity {
  const cache = new Map<NodeId, Connectivity>();
  return (node) => {
    let c = cache.get(node);
    if (c) return c;
    const ins = inputs.get(node);
    const outs = outputs.get(node);
    const bound = boundInputs.get(node);
    if (!ins && !outs && !bound) return EMPTY_CONNECTIVITY;
    c = {
      isInputConnected: (port) => ins?.has(portAddressKey(port)) ?? false,
      isInputBound: (port) => bound?.has(port) ?? false,
      isOutputConnected: (port, kind) =>
        kind === undefined
          ? outs?.has(producerKey("port", port)) === true ||
            outs?.has(producerKey("tap", port)) === true
          : outs?.has(producerKey(kind, port)) === true,
      isWidgetTapConnected: (port) =>
        outs?.has(producerKey("tap", port)) === true,
      inputPorts: () => [...(inputPorts.get(node) ?? [])],
      outputPorts: () =>
        [...(outs ?? [])].map(
          (key) => (JSON.parse(key) as [string, string])[1],
        ),
    };
    cache.set(node, c);
    return c;
  };
}

// ---------------------------------------------------------------------------
// Elaborated interface model
// ---------------------------------------------------------------------------

/**
 * Document-identity address of an elaborated port: what PortRef stores.
 * `port` is the flattened id; it also keys the port's stored value, its
 * layout row and its pin.
 */
export interface PortAddress {
  readonly port: string;
}

/**
 * Where an elaborated item came from. Downstream code branches on THIS
 * role, never on the row kind that produced it.
 */
export type ElaboratedOrigin =
  | { readonly kind: "static" }
  /**
   * A row of one group member. `ghost`: a member the node offers but the
   * document does not store yet (up to the minimum, and the spare one).
   */
  | {
      readonly kind: "member";
      readonly construct: string;
      readonly ordinal: number;
      readonly key: string;
      readonly ghost?: boolean;
    }
  /** A choice's own dropdown; its value is the stored key, never a stored value. */
  | {
      readonly kind: "selector";
      readonly construct: string;
      readonly selected?: string;
    }
  /** A row of the chosen option of a choice. */
  | {
      readonly kind: "branch";
      readonly construct: string;
      readonly option: string;
    }
  /** A type choice's own pin. */
  | {
      readonly kind: "slot";
      readonly construct: string;
      readonly variants?: readonly {
        readonly key: string;
        readonly type: TypeExpr;
      }[];
      readonly selected?: string;
      readonly typeTemplateId?: string;
      readonly defaulted?: true;
    }
  /** A row a type choice reveals: its shared rows and the chosen variant's. */
  | {
      readonly kind: "dependent";
      readonly construct: string;
      readonly variant?: string;
    };

/**
 * One group crossed on the way to an elaborated item, outermost first.
 * `construct` is the group's flattened id and `member` the member's key.
 * `ghost` and `synthetic` mark a member the document does not store yet:
 * it is drawn, never compiled, and a write to it persists it first.
 */
export interface DynamicAncestor {
  readonly construct: string;
  readonly member: DynamicMemberId;
  readonly ordinal: number;
  readonly ghost?: boolean;
  readonly synthetic?: boolean;
}

export interface ElaboratedInput {
  readonly kind: "input";
  readonly address: PortAddress;
  /** Formulas selecting the groups and choices that contain this port. */
  readonly countConditions?: readonly ScopedFormula[];
  /**
   * The id the run receives (the flattened id). Absent on rows that never
   * reach the run: a member the document does not store, a choice's own
   * dropdown (its key travels with the node's stored choices), and rows of
   * options that are not chosen in a dormant census.
   */
  readonly apiName?: string;
  /** Under an option not chosen, including its nested constructs. */
  readonly inactiveOption?: true;
  /** Effective spec; `spec.id` is the flattened id. */
  readonly spec: InputSpec;
  readonly origin: ElaboratedOrigin;
  /** Groups crossed to reach this row. Absent at the node's top scope. */
  readonly ancestry?: readonly DynamicAncestor[];
  /** Value not stored in node.values (a choice's dropdown: the chosen key). */
  readonly derivedValue?: Json;
  /** Declared record a field selector reads, retained when its field alone is promoted. */
  readonly recordSelectionSource?: TypeExpr;
  /** Per-level views of one saved record-field selection, never extra inputs. */
  readonly recordSelectionRows?: readonly {
    readonly record: string;
    readonly value: Json;
    readonly options: readonly {
      readonly value: Json;
      readonly label: string;
    }[];
  }[];
  /** Member state to persist before writing or wiring this row. */
  readonly materialize?: readonly MaterializeFrame[];
  /** A field that declares `automatic` with nothing stored and no wire: the value in use. */
  readonly automatic?: AutomaticState;
  /** The declaration's read scope, including forwarded field bindings. */
  readonly automaticContext?: FormulaContext;
  /** A field that declares `automatic` and holds a fixed value: what it would work out to if emptied. */
  readonly automaticIfEmptied?: AutomaticState;
  /** Hidden dependencies requested only while this fixed field is open. */
  readonly automaticIfEmptiedLookups?: readonly LookupSite[];
  /** Direct user value edits are blocked; wires and action writes are unchanged. */
  readonly readOnly?: true;
  readonly disabled?: true;
  /** Display-only unavailable row: no focus, activation or hover explanation. */
  readonly inert?: true;
  readonly disabledReason?: string;
  /** Keys of the boxes the node draws around this row, outermost first. */
  readonly boxes?: readonly string[];
  /** The rows its widget's `writes` and `reads` name, when it names any. */
  readonly parts?: WidgetParts;
  /**
   * A row no longer part of the node that still has a wire on its output:
   * under an option not chosen or under a type-led pin of another type. It
   * is drawn dimmed, cannot be edited, is never sent, and its wire gives
   * nothing. The text says why.
   */
  readonly kept?: string;
  /** Inside its member's box: the row's own label, drawn in place of the full name. */
  readonly ownLabel?: string;
  /**
   * The widget's fields declared as a lookup, with what the editor holds for
   * each. The answers in use are already in `spec.widget`.
   */
  readonly looked?: Readonly<Partial<Record<LookedWidgetField, LookedState>>>;
  /** Hidden lookup sources read while working out this field's presentation. */
  readonly lookupDependencies?: readonly LookupSite[];
  /** A declared numeric constraint has no usable answer yet; stored corrections must wait. */
  readonly numericConstraintsPending?: true;
  /**
   * Not drawn because of where it sits: its `visible` is false, or a hidden
   * choice or group holds it. Its `spec.hidden` is set, but the run is sent
   * what it would be sent if shown, unlike a field declared `hidden`.
   */
  readonly hiddenByScope?: true;
  /** A containing choice is declared hidden, so a problem cannot reveal this field. */
  readonly hiddenByDeclaration?: true;
}

/**
 * The rows a custom widget names, by the widget's own part names, resolved to
 * flattened ids with the names a formula at the widget's place can use. A
 * name that resolves to no row, or to a row under an option that is not
 * chosen, is left out: the widget treats that part as absent.
 */
export interface WidgetParts {
  readonly writes: Readonly<Record<string, string>>;
  readonly reads: Readonly<Record<string, string>>;
}

/** An editor row: a widget with no value of its own, drawn on its own line where it is written. */
export interface ElaboratedEditor {
  readonly kind: "editor";
  /** Under an option not chosen; present only in a dormant census. */
  readonly inactiveOption?: true;
  /** Flattened layout id. */
  readonly id: string;
  readonly widget: WidgetSpec;
  readonly parts: WidgetParts;
  readonly visible?: Formulated<boolean>;
  readonly section?: string;
  readonly origin: ElaboratedOrigin;
  readonly ancestry?: readonly DynamicAncestor[];
  /** Member state to persist before the editor writes a row of a member the document does not store. */
  readonly materialize?: readonly MaterializeFrame[];
  /** Keys of the boxes the node draws around this row, outermost first. */
  readonly boxes?: readonly string[];
}

/** Why an automatic value could not be worked out, so the default is used. */
export type AutomaticReason =
  | "unknown"
  | "failed"
  | "wrong-type"
  | "argument-unknown"
  | "argument-empty"
  | "lookup-failed"
  | "lookup-timeout"
  | "offline"
  | "paused"
  | "file-unchecked";

/**
 * The value an automatic field has in use. Working it out never writes the
 * document: `value` is shown, and the run works it out again when queued.
 */
export interface AutomaticState {
  /** The worked-out value, or the field's default. */
  readonly value: Json;
  /**
   * 'loading' while a lookup's answer is to come, and 'not-known' while
   * nothing is under way that the field can wait on: the editor is offline,
   * the editing budget is spent, the lookup waits for a file to be checked,
   * an argument reads a value not known yet, or an argument reads a field
   * left empty. `value` is then the default, with no warning. 'default' is
   * a value that cannot be worked out, with the warning.
   */
  readonly state: "worked-out" | "default" | "loading" | "not-known";
  readonly reason?: AutomaticReason;
  /** The label of the empty field an 'argument-empty' value waits for, when the argument is that one field. */
  readonly waitingFor?: string;
  readonly call?: LookupCallSpec;
  /**
   * A lookup's answer kept for these same arguments, shown because a newer
   * one did not come: the newest call failed ('stale') or the editing
   * budget is spent ('paused').
   */
  readonly kept?: "stale" | "paused";
}

export interface ElaboratedOutput {
  readonly kind: "output";
  readonly address: PortAddress;
  readonly spec: OutputSpec;
  /** Formulas selecting the groups and choices that contain this port. */
  readonly countConditions?: readonly ScopedFormula[];
  /** The declared scope of this output's presentation formula. */
  readonly mirrorContext?: FormulaContext;
  /** The declared scope of this output's item-count formula. */
  readonly countContext?: FormulaContext;
  readonly mediaFacts?: ReturnType<NonNullable<ElaborateOptions["inputFacts"]>>;
  readonly origin: ElaboratedOrigin;
  /** Canonical backend output id when it differs from the flattened id. */
  readonly backendId?: string;
  readonly ancestry?: readonly DynamicAncestor[];
  /** False when this output takes no part in wiring: a member the document does not store. */
  readonly wireable?: false;
  /** A wired output outside the current interface: drawn inactive and delivers nothing. */
  readonly kept?: string;
  readonly materialize?: readonly MaterializeFrame[];
  readonly boxes?: readonly string[];
  /** Inside its member's box: the row's own label, drawn in place of the full name. */
  readonly ownLabel?: string;
}

/** A section header as the node draws it. */
export interface ElaboratedSectionSpec {
  readonly kind: "section";
  /** Flattened id: keys the saved open or closed state. */
  readonly id: string;
  readonly displayName?: string;
  readonly collapsedByDefault?: boolean;
  /** False: the open box shows no name, only a small tab that closes it. */
  readonly openName?: false;
}

export interface ElaboratedSection {
  readonly kind: "section";
  readonly spec: ElaboratedSectionSpec;
  /** The section around this one, when nested. */
  readonly section?: string;
  readonly boxes?: readonly string[];
}

/**
 * A box the node draws around rows other than a section's: a group, a
 * member of a group that has more than one row, or the rows of a choice's
 * chosen option. Layout only, like a section. It comes before the rows it
 * holds, and those rows name it in their `boxes`.
 */
export interface ElaboratedBox {
  readonly kind: "box";
  /** Box key: `group:<id>`, `member:<id>.<key>` or `option:<id>`, with the flattened id. */
  readonly id: string;
  readonly box: "group" | "member" | "option";
  /** Flattened id of the group or choice. */
  readonly construct: string;
  /** Shown name: the group's name, or the member's label. */
  readonly label: string;
  /** A group: how many members it shows, not counting the spare one. */
  readonly members?: number;
  /** A group: the most members it declares, when it declares a maximum. */
  readonly maxMembers?: number;
  /** A member: its position in the group, from 0. */
  readonly ordinal?: number;
  /** A member the document does not store yet. */
  readonly ghost?: true;
  /** A group that grows by hand: each member can be removed on the node. */
  readonly byHand?: true;
  /** A group whose stored members can be put in another order (`dynamic.moveMember`). */
  readonly reorderable?: true;
  /** A member: its key in the group. */
  readonly member?: string;
  readonly openName?: false;
  readonly boxes?: readonly string[];
}

/** The key of a group's box, which also keys its saved open state. */
export const groupBoxKey = (path: string): string => `group:${path}`;

/**
 * A required choice whose two options are exactly off and on is drawn as the
 * on/off switch instead of a dropdown. Its row's value is true for "on"; the
 * choice still stores the option's key.
 */
const isSwitchChoice = (row: ChoiceSpec): boolean =>
  row.required &&
  row.options.length === 2 &&
  row.options.some((option) => option.key === "on") &&
  row.options.some((option) => option.key === "off");

/** The option key a switch choice's row stores for the switch's value. */
export const switchChoiceKey = (on: boolean): string => (on ? "on" : "off");

/**
 * A group's add control: a member the node offers when a spare member would
 * show no pin or field (a button-grown group, or a member of only boxes).
 * Not a port: it has no address and never compiles. Activating it dispatches
 * `dynamic.materialize` with `frames`.
 */
export interface ElaboratedGrowth {
  readonly kind: "growth";
  /** Group flattened id. */
  readonly construct: string;
  readonly side: "input" | "output";
  readonly label: string;
  readonly frames: readonly MaterializeFrame[];
  readonly section?: string;
  readonly boxes?: readonly string[];
}

/**
 * Read-only text drawn as a row. A note whose text is a formula or a lookup
 * shows its `unknown` text: the editor does not evaluate it here.
 */
export interface ElaboratedNote {
  readonly kind: "note";
  /** Flattened id. */
  readonly id: string;
  readonly text: string;
  /** The text is the note's "while unknown" answer. */
  readonly unknown?: true;
  /** A note whose text is a lookup: what the editor holds for it, drawn on a line under the text. */
  readonly lookup?: LookedState;
  readonly section?: string;
  readonly boxes?: readonly string[];
  /** Line key of the cell drawn before this one in a `Row`. */
  readonly adjacentTo?: string;
}

/** Why the editor holds no fresh answer for a lookup call. */
export type LookupFailure =
  | "failed"
  | "timeout"
  | "wrong-shape"
  | "invalid-arguments"
  | "unknown"
  | "file-unchecked"
  | "offline";

/** What the editor holds for one lookup call, as the lookup client reports it. */
export type LookupAnswerState =
  | { readonly state: "loading"; readonly answer?: Json }
  | { readonly state: "ready"; readonly answer: Json }
  | {
      readonly state: "stale";
      readonly answer: Json;
      readonly reason: LookupFailure;
    }
  | { readonly state: "unavailable"; readonly reason: LookupFailure }
  | { readonly state: "paused"; readonly answer?: Json };

/** One call of a declared lookup: its wire name and its arguments, worked out. */
export interface LookupCallSpec {
  readonly lookup: string;
  readonly args: readonly Json[];
  /** Native node declaration, retained when a boundary shows the call. */
  readonly nodeType?: string;
}

/**
 * What a part of a field, or a note, worked out by a lookup shows. Only an
 * answer for exactly these arguments is ever used.
 * - off: lookups are not called here (node search, registry previews).
 * - waiting: an argument is not known, so nothing is called; `input` is the
 *   flattened id (or, failing that, the name) of the input it reads.
 * - loading: called, no answer yet.
 * - ready: the answer is used; `refreshing` while a newer one is asked for.
 * - stale: the newest call failed; the answer for these arguments is kept.
 * - unavailable: no answer for these arguments. Without `call` the
 *   arguments themselves failed and nothing was called.
 * - paused: the editing budget is spent; `kept` when an answer is used.
 */
export type LookedState =
  | { readonly state: "off" }
  | { readonly state: "waiting"; readonly input: string }
  | { readonly state: "loading"; readonly call: LookupCallSpec }
  | {
      readonly state: "ready";
      readonly call: LookupCallSpec;
      readonly refreshing?: true;
    }
  | {
      readonly state: "stale";
      readonly call: LookupCallSpec;
      readonly reason: LookupFailure;
    }
  | {
      readonly state: "unavailable";
      readonly call?: LookupCallSpec;
      readonly reason: LookupFailure;
    }
  | {
      readonly state: "paused";
      readonly call: LookupCallSpec;
      readonly kept: boolean;
    };

const isAnswerOption = (item: unknown): boolean =>
  !Array.isArray(item) && normalizeComboOption(item) !== undefined;

/**
 * A lookup's or formula's answer as the value of a widget field, or undefined
 * when it has the wrong shape. A limit of null means no limit; a step must be
 * above zero, and a whole-number field's limits and step whole.
 */
export function lookedAnswerValue(
  widget: Pick<WidgetSpec, "widgetType" | "options">,
  field: LookedWidgetField,
  answer: unknown,
): unknown {
  if (field === "options" || field === "completions") {
    return Array.isArray(answer) && answer.every(isAnswerOption)
      ? answer
      : undefined;
  }
  if (field === "precision") {
    return typeof answer === "number" &&
      Number.isInteger(answer) &&
      answer >= 0 &&
      answer <= 100
      ? answer
      : undefined;
  }
  if (field === "unit") return typeof answer === "string" ? answer : undefined;
  if (answer === null) return field === "step" ? undefined : null;
  const integer = numericStepConstraints(widget).integer;
  const fits =
    typeof answer === "number" &&
    Number.isFinite(answer) &&
    (!integer || Number.isSafeInteger(answer));
  if (!fits && !(integer && isCanonicalUnsafeInteger(answer))) return undefined;
  if (
    field === "step" &&
    (typeof answer === "number" ? answer <= 0 : BigInt(answer as string) <= 0n)
  )
    return undefined;
  return answer;
}

/** A lookup call a drawn node waits on, and whether an answer fits where it is used. */
export interface LookupSite {
  readonly call: LookupCallSpec;
  readonly accepts:
    | "any"
    | "text"
    | {
        readonly widget: Pick<WidgetSpec, "widgetType" | "options">;
        readonly field: LookedWidgetField;
      };
}

/** Check a lookup's transferable answer constraint where the answer is received. */
export function lookupAnswerFits(site: LookupSite, answer: unknown): boolean {
  return (
    site.accepts === "any" ||
    (site.accepts === "text"
      ? typeof answer === "string"
      : lookedAnswerValue(site.accepts.widget, site.accepts.field, answer) !==
        undefined)
  );
}

/**
 * The calls the lookup fields, automatic fields and notes of an elaborated
 * node are loading for, or hold an answer for. A fixed automatic field's
 * call is made only while that field is open (`openField`, its value key),
 * where it shows what emptying it would give; it comes last, so the other
 * sites keep their places.
 */
export function lookupSitesOf(
  items: readonly ElaboratedItem[],
  openField?: string,
): LookupSite[] {
  const sites: LookupSite[] = [];
  for (const item of items) {
    if (
      item.kind === "note" &&
      item.lookup !== undefined &&
      "call" in item.lookup &&
      item.lookup.call !== undefined
    ) {
      sites.push({ call: item.lookup.call, accepts: "text" });
    }
    if (item.kind !== "input") continue;
    // An automatic field takes any answer: one that is not a value of the
    // field gives its default with the warning, as the run does.
    if (item.automatic?.call !== undefined)
      sites.push({ call: item.automatic.call, accepts: "any" });
    if (item.looked === undefined) continue;
    const widget = item.spec.widget;
    if (widget === undefined) continue;
    for (const [field, state] of Object.entries(item.looked) as [
      LookedWidgetField,
      LookedState,
    ][]) {
      if (!("call" in state) || state.call === undefined) continue;
      sites.push({
        call: state.call,
        accepts: {
          widget: { widgetType: widget.widgetType, options: widget.options },
          field,
        },
      });
    }
  }
  const open =
    openField === undefined
      ? undefined
      : items.find(
          (item): item is ElaboratedInput =>
            item.kind === "input" && valueKeyOf(item) === openField,
        );
  if (open?.automaticIfEmptied?.call !== undefined)
    sites.push({ call: open.automaticIfEmptied.call, accepts: "any" });
  sites.push(...(open?.automaticIfEmptiedLookups ?? []));
  return sites;
}

const jsonOf = (value: FormulaValue): Json => {
  const scalar = (item: unknown): Json =>
    typeof item === "bigint"
      ? item >= BigInt(Number.MIN_SAFE_INTEGER) &&
        item <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(item)
        : item.toString()
      : (item as Json);
  return Array.isArray(value) ? value.map(scalar) : scalar(value);
};

const limitOf = (value: unknown): bigint | number | undefined =>
  typeof value === "number"
    ? value
    : isCanonicalUnsafeInteger(value)
      ? BigInt(value)
      : undefined;

/** An action drawn as a row; the button runner (actions/runner.ts) runs its steps. */
export interface ElaboratedButton {
  readonly kind: "button";
  /** Flattened id. */
  readonly id: string;
  readonly label: string;
  /** The button's `enabled` worked out to false; absent when enabled, unknown or failed. */
  readonly enabled?: false;
  readonly disabledReason?: string;
  readonly tooltip?: string;
  /** The declaration: its steps, icon, tooltip and the formulas that enable it. */
  readonly spec: ButtonSpec;
  readonly section?: string;
  readonly boxes?: readonly string[];
  /** Line key of the cell drawn before this one in a `Row`. */
  readonly adjacentTo?: string;
}

/** The key a cell of a `Row` names the cell before it by: an input's flattened id, or a note's or button's. */
export const lineKeyOf = (item: ElaboratedItem): string | undefined =>
  item.kind === "input"
    ? item.spec.id
    : item.kind === "note" || item.kind === "button"
      ? `${item.kind}:${item.id}`
      : undefined;

export type ElaboratedItem =
  | ElaboratedInput
  | ElaboratedOutput
  | ElaboratedSection
  | ElaboratedBox
  | ElaboratedGrowth
  | ElaboratedNote
  | ElaboratedButton
  | ElaboratedEditor
  | {
      readonly kind: "preview";
      readonly id: string;
      readonly boxes?: readonly string[];
    };

/** A value read by another occurrence, with the lookup calls needed to know it. */
export interface ElaboratedFormulaValue {
  readonly value?: unknown;
  readonly groupKeys?: readonly string[];
  readonly unknown?: true;
  readonly linked?: true;
  readonly pending?: true;
  readonly lookups?: readonly LookupSite[];
}

export interface ElaboratedInterface {
  /** Ordered as the body declares; view members with fixed names follow name order, others stored order. */
  readonly items: readonly ElaboratedItem[];
  /** Active formula references, including pending lookup provenance and non-rendered state. */
  readonly formulaValues: Readonly<Record<string, ElaboratedFormulaValue>>;
  /** Calls needed by formulas whose source fields are not shown on this node. */
  readonly lookupDependencies?: readonly LookupSite[];
  /** Lookup sources of a row's structural and presentation formulas, by flattened row id. */
  readonly rowLookupDependencies?: Readonly<
    Record<string, readonly LookupSite[]>
  >;
  /** Node menu labels worked out in the same scope as body labels. */
  readonly menu?: readonly { readonly id: string; readonly label: string }[];
  readonly chunkSafe?: Pick<
    NonNullable<NodeSchema["chunkSafe"]>,
    "inputs" | "outputs"
  >;
  /** Non-port values the run carries. */
  readonly submissionValues: readonly {
    readonly path: string;
    readonly apiPath: string;
    readonly value: Json;
  }[];
  /** Declared persisted state, including values that do not take part in the run. */
  readonly statePaths?: readonly string[];
  /** Member keys in run order: stored groups and count-grown groups that hold outputs. */
  readonly outputMembers?: Readonly<Record<string, readonly string[]>>;
  /** Display-only member order; unresolved or over-cap counts have no entry. */
  readonly mirrorMembers?: Readonly<Record<string, readonly string[]>>;
  /** Membership dependencies, including choices and empty groups. */
  readonly countPathConditions?: Readonly<
    Record<string, readonly ScopedFormula[]>
  >;
  /** The key of every choice and type choice that takes part in the run, by flattened id. */
  readonly choices?: Readonly<Record<string, string>>;
  /**
   * Required choices that take part in the node with no stored key and no
   * leader, with the start key the node shows for each (view mode only).
   */
  readonly unstoredChoices?: Readonly<Record<string, string>>;
  /** Declared record selections whose missing or path-only value needs a saved snapshot. */
  readonly unstoredRecordSelections?: Readonly<Record<string, string>>;
  /**
   * Groups that grow by hand and take part in the node with fewer stored
   * members than their minimum, with the members that reach it (view mode only).
   */
  readonly unstoredMinimums?: Readonly<Record<string, MaterializeFrame>>;
  /** Flattened id of every group, choice and type choice the node holds (not offered members). */
  readonly constructs: readonly string[];
  /** The groups among `constructs`. */
  readonly groups: readonly string[];
  /**
   * The node's `titleSuffix` worked out: at most 64 characters, a line break
   * read as a space. Absent when unknown, failed or empty.
   */
  readonly titleSuffix?: string;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Whether `address` lies in a member the node does not have: under one of its
 * groups, in a member none of whose rows the node draws (a member its group
 * does not store, or past a count). An offered member is not one the node has.
 */
export function inGoneMember(
  elaborated: ElaboratedInterface,
  address: string,
): boolean {
  const drawn = elaborated.items.flatMap((item) =>
    (item.kind === "input" || item.kind === "output") &&
    !(item.origin.kind === "member" && item.origin.ghost === true) &&
    item.ancestry?.some((entry) => entry.ghost) !== true
      ? [item.address.port]
      : [],
  );
  return elaborated.groups.some((group) => {
    if (!address.startsWith(`${group}.`)) return false;
    const member = `${group}.${address.slice(group.length + 1).split(".")[0]}`;
    return !drawn.some(
      (port) => port === member || port.startsWith(`${member}.`),
    );
  });
}

/**
 * The refs of a failed node rule (`node.rule.failed`) on a node: the field
 * when its check reads exactly one, which makes it that field's problem,
 * else the node as a whole.
 */
export function ruleProblemRefs(
  diagnostic: Diagnostic,
  graphId: string,
  nodeId: string,
): readonly DiagnosticRef[] {
  const fields = diagnostic.data?.["fields"];
  const field =
    Array.isArray(fields) &&
    fields.length === 1 &&
    typeof fields[0] === "string"
      ? fields[0]
      : undefined;
  return [
    field === undefined
      ? { graphId, nodeId }
      : { graphId, nodeId, portId: field, valueKey: field, direction: "input" },
  ];
}

export const elabInputsOf = (
  e: Pick<ElaboratedInterface, "items">,
): readonly ElaboratedInput[] =>
  e.items.filter((i): i is ElaboratedInput => i.kind === "input");
export const elabOutputsOf = (
  e: Pick<ElaboratedInterface, "items">,
): readonly ElaboratedOutput[] =>
  e.items.filter((i): i is ElaboratedOutput => i.kind === "output");

/**
 * The node.values key an elaborated input's value persists under: its
 * flattened id. The one rule compile, the canvas and the app share.
 */
export const valueKeyOf = (i: ElaboratedInput): string => i.address.port;

/**
 * A run refuses this input when it has no usable value and no wire
 * (`compile.input.missing`): it is required, reaches the run, and has no
 * value to be sent in its place, such as an asset field or a choice whose
 * options all come from the server. Cleared assets store null or an empty file list.
 */
export function missingInputValue(i: ElaboratedInput, value: unknown): boolean {
  const spec = i.spec;
  if (i.apiName === undefined || spec.optional) return false;
  if (i.origin.kind === "member" && i.origin.ghost === true) return false;
  if (spec.hidden === true && i.hiddenByScope !== true) return false;
  if (value !== undefined)
    return (
      isAssetWidgetInput(spec) &&
      spec.widget?.selection !== true &&
      (value === null ||
        (assetMultiSelect(spec.type) &&
          Array.isArray(value) &&
          value.length === 0))
    );
  if (spec.automatic !== undefined || spec.widget?.automatic === true)
    return false;
  return (
    spec.widget === undefined ||
    sentWhenUnset(sentSpecOf(spec, i.hiddenByScope)) === undefined
  );
}

/**
 * A Switch's member inputs that take part in the run (not the offered add
 * slot), by value key, in stored order.
 */
export const selectorMembersOf = (
  selector: NodeSelectorSpec,
  inputs: readonly ElaboratedInput[],
): readonly string[] =>
  inputs
    .filter(
      (input) =>
        input.apiName !== undefined &&
        valueKeyOf(input).startsWith(`${selector.group}.`),
    )
    .map(valueKeyOf);

// ---------------------------------------------------------------------------
// Options and budget
// ---------------------------------------------------------------------------

/**
 * Hard elaboration limits, one set with the engine: a body nests at most 16
 * boxes, a group holds at most 512 members, and a node has at most 1024
 * flattened rows. Exhaustion stops elaboration with one error.
 */
export interface ElabBudget {
  readonly maxDepth: number;
  readonly maxItems: number;
  readonly maxMembers: number;
}

export const DEFAULT_ELAB_BUDGET: ElabBudget = {
  maxDepth: 16,
  maxItems: 1024,
  maxMembers: 512,
};

/**
 * The facts the engine reads from a chosen file. A video also gives its
 * stream's ticks per second, the time its first frame starts at, and how many
 * frames sit off even spacing, which a picture before a run needs to keep the
 * frames a run keeps.
 */
export type FileFactName =
  | "width"
  | "height"
  | "frames"
  | "fps"
  | "duration"
  | "tickRate"
  | "startTime"
  | "unevenFrames";

export interface ElaborateOptions {
  readonly budget?: Partial<ElabBudget>;
  /**
   * True (the default) is the node as drawn: a group also shows the members
   * the document does not store yet, up to its minimum and one spare. False
   * is the node as the run sees it: only stored members, and a group whose
   * required rows have fewer stored members than its minimum is an error,
   * as the engine refuses that run.
   */
  readonly promoteGhosts?: boolean;
  /** Read-only stored-value census: also the rows of options and variants that are not chosen. */
  readonly includeDormant?: boolean;
  /** A bounded dormant census of one input, retaining its enclosing scopes. */
  readonly inputPort?: string;
  /** Settled execution semantics for dependencies outside a targeted census. */
  readonly inputContext?: ElaboratedInterface;
  /** Node identity for diagnostic anchors. */
  readonly nodeId?: NodeId;
  /**
   * What the editor holds for a lookup call, by the lookup's wire name and
   * its arguments. A call it holds nothing for is loading. Absent where
   * lookups are not called, such as node search and registry previews.
   */
  readonly lookupAnswers?: (
    lookup: string,
    args: readonly Json[],
  ) => LookupAnswerState | undefined;
  /**
   * Already-authorized decoded answers held for the node's target engine,
   * keyed by digest. Reading here must not start requests; an absent answer
   * leaves its facts unknown. The host owns loading and failure diagnostics.
   * JSON numbers for dimensions and frame counts become formula integers;
   * rates and durations stay decimals, including integral rates and durations.
   */
  readonly fileFacts?: (
    digest: string,
  ) => Readonly<Partial<Record<FileFactName, number>>> | undefined;
  /** Occurrence-local lower estimates used by count formulas, not the stored count widget. */
  readonly listCountValues?: Readonly<Record<string, number>>;
  /** Held media facts. Sizes are width x height text for each ordered list item. */
  readonly inputFacts?: (path: string) =>
    | (Readonly<Partial<Record<FileFactName, number>>> & {
        readonly sizes?: readonly string[];
        readonly clipCount?: number;
        /** Picture frames covered by each temporal latent cell, including zero-frame guides. */
        readonly frameSizes?: readonly number[];
        readonly kind?: string;
        /** Facts deferred to execution, rather than unavailable or invalid file facts. */
        readonly pending?: readonly FileFactName[];
      })
    | undefined;
  /**
   * Flattened ids of rows that have a problem (an error or a warning) found
   * outside elaboration. Such a row, and every box that holds it, shows even
   * when its `visible` is false.
   */
  readonly problemRows?: ReadonlySet<string>;
  /**
   * When given, receives the formula context of every scope the walk enters,
   * keyed by the scope's flattened prefix ('' for the body, 'loras.lora_1.'
   * for a member, 'format.' for a choice's option). The button runner reads
   * it to work out a step's formulas where the button sits.
   */
  readonly formulaContexts?: Map<string, FormulaContext>;
  /** Document-static value delivered to a linked input; undefined remains unknown. */
  readonly incomingValue?: (path: string) => Json | undefined;
  /** Connected producer's resolved type, independent of its execution value. */
  readonly incomingType?: (path: string) => string | undefined;
  /** Workflow-known list counts only; estimates and opaque values stay unknown. */
  readonly listCountOf?: (path: string) => number | undefined;
  /** Outer shape of the connected producer, even when its element type is unresolved. */
  readonly incomingCardinality?: (
    path: string,
    source?: OuterSource,
  ) => "list" | "scalar" | "unknown";
  /** Read-only branch selection for structural boundary type checks, not stored state. */
  readonly hypotheticalChoices?: Readonly<Record<string, string>>;
  /**
   * The generation setting found in the workflow feeding one of the node's
   * inputs, or undefined when none is found. Absent where the node's
   * workflow is not known: such a field then shows nothing.
   */
  readonly upstream?: (
    input: string,
    setting: UpstreamSetting,
  ) => Json | undefined;
}

/** What a formula sees in one scope of a node, and where each name it reads is stored. */
export interface FormulaContext {
  readonly scope: FormulaScope;
  readonly values: FormulaValues;
  /** Unexposed values captured by a forwarded declaration, including asset references. */
  readonly fixed?: ReadonlyMap<
    string,
    { readonly value: unknown; readonly linked?: true }
  >;
  /** Names under choice options that are not selected. */
  readonly unknown?: ReadonlySet<string>;
  /** The selected file behind a numeric fact, without fetching its metadata. */
  readonly fileFactDigests?: ReadonlyMap<string, string>;
  /** Each name's flattened id. */
  readonly paths: ReadonlyMap<string, string>;
  /** The scope is a member the node shows but does not store. */
  readonly ghost?: true;
}

export interface ScopedFormula {
  readonly formula: string;
  readonly context: FormulaContext;
  /** The selected key a choice leader must reproduce. */
  readonly value?: FormulaValue;
}

// ---------------------------------------------------------------------------
// Materialization frames (the bridge from an offered member to commands)
// ---------------------------------------------------------------------------

/** One group's members to persist, as `dynamic.materialize` takes them. */
export interface MaterializeFrame {
  /** Group flattened id, the key of its state in NodeData.dynamic. */
  readonly construct: string;
  /** Member keys to append, in order. */
  readonly members: readonly string[];
  /** The group's counter after these members, so a removed key is never offered again. */
  readonly seq?: number;
}

/**
 * The `dynamic.materialize` frames that make `target` persistable: every
 * offered member on its path, with the offered members before it in the same
 * group. Undefined when everything on the path is stored.
 */
export function materializeFramesOf(
  _items: readonly ElaboratedItem[],
  target: ElaboratedInput | ElaboratedOutput,
): readonly MaterializeFrame[] | undefined {
  return target.materialize;
}

// ---------------------------------------------------------------------------
// Elaboration
// ---------------------------------------------------------------------------

/** One scope a formula sees: its flattened prefix, its rows, and its member. */
interface FormulaFrame {
  readonly prefix: string;
  readonly rows: readonly OptionRow[];
  readonly nodeType?: string;
  readonly index?: number;
  readonly key?: string;
  /** Names of this scope under the options of its choice that are not chosen. */
  readonly hidden?: ReadonlySet<string>;
  /** An inner node's scope around a construct a subgraph node shows whole. */
  readonly outer?: Readonly<Record<string, OuterName>>;
}

interface Scope {
  /** Flattened prefix of this scope's rows: '' or 'loras.lora0.'. */
  readonly prefix: string;
  /** False below a member past the minimum of an optional-after-minimum group. */
  readonly required: boolean;
  /** Inside a member the document does not store. */
  readonly ghost: boolean;
  /** Inside an option or variant that is not chosen (dormant census only). */
  readonly dormant: boolean;
  readonly inactiveOption?: true;
  /** A parent count is unresolved or exceeds the visible member cap. */
  readonly mirrorUnavailable?: true;
  readonly countConditions?: readonly ScopedFormula[];
  readonly hidden: boolean;
  readonly hiddenByDeclaration?: true;
  readonly origin: ElaboratedOrigin;
  readonly ancestry: readonly DynamicAncestor[];
  readonly frames?: readonly MaterializeFrame[];
  readonly section?: string;
  /** Keys of the boxes drawn around this scope's rows, outermost first. */
  readonly boxes: readonly string[];
  /** Type-variable scope of an independent-types member (`group.key`). */
  readonly typeMember?: string;
  /** Prefix for the labels of a record member's rows. */
  readonly labelPrefix?: string;
  /** The rows are inside their member's box, which already names the member. */
  readonly inMemberBox?: boolean;
  readonly formulaFrames: readonly FormulaFrame[];
  /** Use overrides for the shared rows of the choice whose option this is. */
  readonly shared?: ReadonlyMap<string, BodyRow>;
  /** Rows kept only for a wire on their output (see ElaboratedInput.kept): why they are kept. */
  readonly kept?: string;
}

const scopeType = (type: TypeExpr, member: string): TypeExpr => {
  if (
    type.kind === "variable" ||
    (type.kind === "record" && type.templateId !== undefined)
  )
    return { ...type, templateId: `${member}:${type.templateId}` };
  if (type.kind === "tuple")
    return {
      ...type,
      elements: type.elements.map((element) => scopeType(element, member)),
    };
  if (type.kind === "list" || type.kind === "asset" || type.kind === "stream")
    return { ...type, element: scopeType(type.element, member) };
  return type;
};

/** The pin type of a type choice before a variant is chosen. */
function slotTypeOf(choice: TypeChoiceSpec): TypeExpr {
  if (choice.type !== undefined) return choice.type;
  const variants = choice.variants ?? [];
  if (variants.length === 1) return variants[0]!.type;
  const single = variants.find(
    (variant) => variant.type.kind === "concrete",
  )?.type;
  if (
    variants.length === 2 &&
    single !== undefined &&
    variants.some(
      (variant) =>
        variant.type.kind === "list" &&
        canonicalTypeIdOf(variant.type.element) === canonicalTypeIdOf(single),
    )
  )
    return single;
  if (
    variants.length > 1 &&
    variants.every((variant) => variant.type.kind === "concrete")
  ) {
    const names = [
      ...new Set(
        variants.map(
          (variant) =>
            (variant.type as Extract<TypeExpr, { kind: "concrete" }>).name,
        ),
      ),
    ];
    return names.length === 1
      ? { kind: "concrete", name: names[0]! }
      : { kind: "union", names };
  }
  return { kind: "wildcard" };
}

/** A literal label, or undefined when the label is a formula (formula labels are worked out where they are drawn). */
const literalText = (
  value: string | { readonly formula: string } | undefined,
): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** A stored JSON value as a formula reads it, for a row of `kind`. */
function formulaValueOf(
  raw: unknown,
  kind: FormulaNameKind,
): FormulaValue | Unknown {
  if (
    raw === undefined ||
    raw === null ||
    typeof raw === "boolean" ||
    typeof raw === "string"
  )
    return raw ?? null;
  if (typeof raw === "number") {
    if (kind === "int" && Number.isSafeInteger(raw)) return BigInt(raw);
    return raw;
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const big = (raw as Record<string, unknown>)["$int"];
    if (typeof big === "string" && /^-?[0-9]+$/.test(big)) return BigInt(big);
    return UNKNOWN;
  }
  if (Array.isArray(raw)) {
    const items: (bigint | number | boolean | string | null)[] = [];
    for (const item of raw) {
      const value = formulaValueOf(
        item,
        kind.endsWith("[]") ? (kind.slice(0, -2) as FormulaNameKind) : kind,
      );
      if (value === UNKNOWN || Array.isArray(value)) return UNKNOWN;
      items.push(value as bigint | number | boolean | string | null);
    }
    return items;
  }
  return UNKNOWN;
}

type AutomaticKind = "int" | "float" | "number" | "text" | "choice" | "bool";

const PLAIN_NAME = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*$/;

/**
 * A setting looked for upstream and not found: its row is an optional field
 * with nothing stored, empty and not marked as worked out.
 */
function notFoundUpstream(spec: InputSpec, outcome: AutomaticState): boolean {
  return isUpstreamSpec(spec.automatic) && outcome.state !== "worked-out";
}

/** A lookup-backed field whose value is still to come: what reads it reads unknown, not its default. */
function waiting(outcome: AutomaticState): boolean {
  return outcome.state === "loading" || outcome.state === "not-known";
}

/** The kind of field an automatic value fills (the engine's `automatic_kind`). */
function automaticKindOf(type: TypeExpr): AutomaticKind | undefined {
  if (type.kind === "union") {
    return type.names.length === 2 &&
      type.names.includes("INT") &&
      type.names.includes("FLOAT")
      ? "number"
      : undefined;
  }
  if (type.kind !== "concrete") return undefined;
  return (
    {
      INT: "int",
      FLOAT: "float",
      STRING: "text",
      COMBO: "choice",
      BOOLEAN: "bool",
    } as const
  )[type.name as "INT"];
}

/**
 * A worked-out value as the field stores it, or undefined when it is not a
 * value of the field: a decimal fills a whole-number field only when it is
 * exactly whole, a whole number fills a decimal one, and a choice is one of
 * its static options.
 */
export function automaticValueOf(
  row: InputSpec,
  value: FormulaValue | Json,
): Json | undefined {
  const kind = automaticKindOf(row.type);
  if (kind === undefined) return undefined;
  if (kind === "bool") return typeof value === "boolean" ? value : undefined;
  if (kind === "text" || kind === "choice") {
    if (typeof value !== "string") return undefined;
    const widget = row.widget;
    const options =
      kind === "choice" &&
      widget !== undefined &&
      widget.remote === undefined &&
      !widget.editableOptions
        ? widget.options["options"]
        : undefined;
    if (
      Array.isArray(options) &&
      !options.some((option) => normalizeComboOption(option)?.value === value)
    )
      return undefined;
    return value;
  }
  if (typeof value === "bigint")
    return Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return kind !== "int" || Number.isInteger(value) ? value : undefined;
}

/** Formula values worked out only when the formula reads them. */
class LazyValues<T = FormulaValue | Unknown> extends Map<string, T> {
  private readonly thunks = new Map<string, () => T | undefined>();
  constructor(
    values?: ReadonlyMap<string, T>,
    private readonly deferred?: {
      readonly names: ReadonlySet<string>;
      readonly read: (name: string) => T | undefined;
    },
    private readonly base?: {
      readonly list: readonly string[];
      readonly names: ReadonlySet<string>;
      readonly read: (name: string) => T | undefined;
    },
  ) {
    super(values);
  }
  setLazy(name: string, thunk: () => T | undefined): void {
    this.thunks.set(name, thunk);
  }
  deferredNames(): readonly string[] {
    if (
      this.base !== undefined &&
      this.size === 0 &&
      this.thunks.size === 0 &&
      this.deferred === undefined
    ) {
      return this.base.list;
    }
    if (this.base !== undefined && this.thunks.size > 0) {
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const name of this.base.list) {
        if (!this.has(name) && !seen.has(name)) {
          seen.add(name);
          ordered.push(name);
        }
      }
      for (const name of this.thunks.keys()) {
        if (!this.has(name) && !seen.has(name)) {
          seen.add(name);
          ordered.push(name);
        }
      }
      for (const name of this.deferred?.names ?? []) {
        if (!this.has(name) && !seen.has(name)) {
          seen.add(name);
          ordered.push(name);
        }
      }
      return ordered;
    }
    return [
      ...(this.base?.list ?? []),
      ...this.thunks.keys(),
      ...(this.deferred?.names ?? []),
    ].filter((name) => !this.has(name));
  }
  deferredUnreadSet(): ReadonlySet<string> | undefined {
    return this.base !== undefined &&
      this.size === 0 &&
      this.thunks.size === 0 &&
      this.deferred === undefined
      ? this.base.names
      : undefined;
  }
  override get(name: string): T | undefined {
    if (!super.has(name)) {
      if (this.thunks.has(name)) {
        const value = this.thunks.get(name)!();
        if (value !== undefined) super.set(name, value);
      } else if (this.base?.names.has(name)) {
        const value = this.base.read(name);
        if (value !== undefined) super.set(name, value);
      } else if (this.deferred?.names.has(name)) {
        const value = this.deferred.read(name);
        if (value !== undefined) super.set(name, value);
      }
    }
    return super.get(name);
  }
}

const sameInUse = (
  a: ReadonlyMap<string, Json | Unknown>,
  b: ReadonlyMap<string, Json | Unknown>,
): boolean =>
  a.size === b.size &&
  [...a].every(
    ([key, value]) =>
      b.has(key) &&
      JSON.stringify(b.get(key)) === JSON.stringify(value) &&
      (value === UNKNOWN) === (b.get(key) === UNKNOWN),
  );

/** Passes a node's choice keys take to settle; a longer chain of formulas is refused. */
const MAX_CHOICE_PASSES = 8;

type InterfaceNode = Pick<
  NodeData,
  "values" | "dynamic" | "additionalInputs" | "region"
> &
  Partial<Pick<NodeData, "id">>;
const interfaceStateOf = (node: InterfaceNode) => ({
  values: node.values,
  dynamic: node.dynamic,
  additionalInputs: node.additionalInputs,
  region: node.region,
});
interface RememberedNode {
  readonly source: ReturnType<typeof interfaceStateOf>;
  readonly questions: Map<string, RememberedInterface[]>;
}
type InterfaceRead = {
  readonly source: "connectivity" | "options";
  readonly name: string;
  readonly args: readonly unknown[];
  readonly answer: unknown;
};
interface RememberedInterface {
  readonly schema: NodeSchema;
  readonly node: ReturnType<typeof interfaceStateOf>;
  readonly options: Readonly<Record<string, unknown>>;
  readonly reads: readonly InterfaceRead[];
  readonly frame: InterfaceFrame;
  readonly branches: ReadonlyMap<object, readonly (string | number)[]>;
  readonly resultBranches: ReadonlyMap<object, readonly (string | number)[]>;
  readonly deferred: Map<
    DeferredValues,
    Map<
      string,
      { readonly answer: unknown; readonly reads: readonly InterfaceRead[] }
    >
  >;
}

interface InterfaceFrame {
  readonly result: ElaboratedInterface;
  readonly contexts: ReadonlyMap<string, FormulaContext>;
}

/** A retained map describes its unread values without holding their document callbacks. */
class DeferredValues extends Map<string, unknown> {
  readonly unread: ReadonlySet<string>;
  constructor(
    values: ReadonlyMap<string, unknown>,
    readonly names: readonly string[],
    readonly path: readonly (string | number)[],
    unread?: ReadonlySet<string>,
  ) {
    super(values);
    this.unread = unread ?? new Set(names);
  }
}

/** Copy only branches containing lazy maps; ordinary interface rows remain shared. */
function mapInterfaceValues<T>(
  value: T,
  visit: (
    value: LazyValues<unknown> | DeferredValues,
    path: readonly (string | number)[],
  ) => unknown,
  visitOnly?: ReadonlyMap<object, readonly (string | number)[]>,
  changed?: Map<object, readonly (string | number)[]>,
  skipObjects?: WeakSet<object>,
): T {
  const seen = new Map<object, unknown>();
  const walk = (item: unknown, path: readonly (string | number)[]): unknown => {
    if (item === null || typeof item !== "object" || item instanceof Set)
      return item;
    if (skipObjects?.has(item)) return item;
    if (seen.has(item)) return seen.get(item);
    if (item instanceof LazyValues || item instanceof DeferredValues) {
      const result = visit(item, path);
      seen.set(item, result);
      return result;
    }
    if (visitOnly !== undefined && !visitOnly.has(item)) return item;
    if (visitOnly !== undefined) {
      const result =
        item instanceof Map
          ? new Map(item)
          : Array.isArray(item)
            ? item.slice()
            : { ...item };
      seen.set(item, result);
      for (const key of visitOnly.get(item)!) {
        const child =
          item instanceof Map
            ? item.get(key)
            : (item as Record<string | number, unknown>)[key];
        const next = walk(child, [...path, key]);
        if (result instanceof Map) result.set(key, next);
        else (result as Record<string | number, unknown>)[key] = next;
      }
      return result;
    }
    const changedKeys: (string | number)[] = [];
    let result = item;
    if (item instanceof Map) {
      for (const [key, child] of item.entries()) {
        if (
          child === null ||
          typeof child !== "object" ||
          child instanceof Set ||
          skipObjects?.has(child)
        )
          continue;
        const next = walk(child, [...path, key as string | number]);
        if (next === child) continue;
        if (result === item) result = new Map(item);
        changedKeys.push(key as string | number);
        (result as Map<unknown, unknown>).set(key, next);
      }
    } else if (Array.isArray(item)) {
      for (let index = 0; index < item.length; index++) {
        const child = item[index];
        if (
          child === null ||
          typeof child !== "object" ||
          child instanceof Set ||
          skipObjects?.has(child)
        )
          continue;
        const next = walk(child, [...path, index]);
        if (next === child) continue;
        if (result === item) result = item.slice();
        changedKeys.push(index);
        (result as unknown[])[index] = next;
      }
    } else {
      for (const key of Object.keys(item)) {
        const child = (item as Record<string, unknown>)[key];
        if (
          child === null ||
          typeof child !== "object" ||
          child instanceof Set ||
          skipObjects?.has(child)
        )
          continue;
        const next = walk(child, [...path, key]);
        if (next === child) continue;
        if (result === item) result = { ...item };
        changedKeys.push(key);
        (result as Record<string, unknown>)[key] = next;
      }
    }
    if (changedKeys.length > 0) changed?.set(result, changedKeys);
    seen.set(item, result);
    return result;
  };
  return walk(value, []) as T;
}

const retainInterface = (
  frame: InterfaceFrame,
  branches?: Map<object, readonly (string | number)[]>,
  skipObjects?: WeakSet<object>,
): InterfaceFrame =>
  mapInterfaceValues(
    frame,
    (value, path) =>
      value instanceof LazyValues
        ? new DeferredValues(
            value,
            value.deferredNames(),
            path,
            value.deferredUnreadSet(),
          )
        : new DeferredValues(value, value.names, path, value.unread),
    undefined,
    branches,
    skipObjects,
  );

function sameInterfaceInput(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return false;
  if (
    a instanceof DeferredValues ||
    b instanceof DeferredValues ||
    a instanceof LazyValues ||
    b instanceof LazyValues
  ) {
    if (
      !(a instanceof DeferredValues || a instanceof LazyValues) ||
      !(b instanceof DeferredValues || b instanceof LazyValues)
    )
      return false;
    if (
      !sameInterfaceInput(
        a instanceof LazyValues ? a.deferredNames() : a.names,
        b instanceof LazyValues ? b.deferredNames() : b.names,
      )
    )
      return false;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size)
      return false;
    for (const [key, value] of a)
      if (!b.has(key) || !sameInterfaceInput(value, b.get(key))) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size)
      return false;
    for (const value of a) if (!b.has(value)) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length)
      return false;
    for (let index = 0; index < a.length; index++)
      if (!sameInterfaceInput(a[index], b[index])) return false;
    return true;
  }
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameInterfaceInput(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    )
  );
}

let interfaceMemory: ElaborationMemory | undefined;
let taskMemory: ElaborationMemory | undefined;
let comparingInterface = false;
declare const __DINKSTER_COMPARE_INTERFACES__: boolean;

/** Run a comparison check without counting work or recording in ElaborationMemory. */
export function unrememberedComparison<T>(check: () => T): T {
  const wasComparing = comparingInterface;
  comparingInterface = true;
  try {
    return uncounted(check);
  } finally {
    comparingInterface = wasComparing;
  }
}

// Callers can pass wider solver options. Only this contract affects elaboration;
// requiring every key here keeps new options part of dependency validation.
const interfaceOptions: Record<keyof ElaborateOptions, true> = {
  budget: true,
  promoteGhosts: true,
  includeDormant: true,
  inputPort: true,
  inputContext: true,
  nodeId: true,
  lookupAnswers: true,
  fileFacts: true,
  listCountValues: true,
  inputFacts: true,
  problemRows: true,
  formulaContexts: true,
  incomingValue: true,
  incomingType: true,
  listCountOf: true,
  incomingCardinality: true,
  hypotheticalChoices: true,
  upstream: true,
};

interface LineageGraphMemory {
  readonly def: WorkflowDocument["graphs"][string];
  readonly byId: ReadonlyMap<
    string,
    {
      readonly node: WorkflowDocument["graphs"][string]["nodes"][string];
      readonly key: string;
    }
  >;
}

interface LineageMemory {
  readonly entries: Map<string, RememberedNode>;
  readonly synthetic: Map<string, Map<string, RememberedInterface[]>>;
  lastGraphs: WorkflowDocument["graphs"] | undefined;
  lastSchemasRef: ReadonlyMap<string, NodeSchema> | undefined;
  readonly subgraphSchemas: Map<string, NodeSchema[]>;
  equalSubgraphSchemas: WeakMap<NodeSchema, NodeSchema>;
  countedDeclarations: WeakSet<NodeSchema>;
  readonly countedSubgraphTypes: Set<string>;
  readonly perGraph: Map<string, LineageGraphMemory>;
  valuesOwners: WeakMap<object, readonly string[]>;
  readonly idOwners: Map<string, readonly string[]>;
}

/** Workers retain current-document answers; other callers share only the current task. */
export class ElaborationMemory {
  private readonly documents = new Map<string, LineageMemory>();
  // Derived schemas are immutable but may be rebuilt by several resolvers.
  private equalSchemas = new WeakMap<NodeSchema, WeakSet<NodeSchema>>();
  private readonly reading = new Set<string>();
  private lastSchemasRef: ReadonlyMap<string, NodeSchema> | undefined;
  private declarations = new WeakSet<NodeSchema>();
  private unowned = new WeakMap<
    object,
    {
      readonly key: string;
      readonly questions: Map<string, RememberedInterface[]>;
    }
  >();
  private nextUnowned = 0;
  private activeState: LineageMemory | undefined;
  private current: Map<string, RememberedNode> | undefined;
  readonly counts = {
    hits: 0,
    evaluated: 0,
    compared: 0,
    unowned: 0,
    reentrant: 0,
    inherited: 0,
  };

  constructor(
    private readonly compare = typeof __DINKSTER_COMPARE_INTERFACES__ !==
      "undefined" && __DINKSTER_COMPARE_INTERFACES__,
  ) {}

  activate(
    document: WorkflowDocument | undefined,
    schemas?: ReadonlyMap<string, NodeSchema>,
  ): void {
    interfaceMemory = this;
    this.unowned = new WeakMap();
    if (schemas === undefined) {
      this.lastSchemasRef = undefined;
      this.declarations = new WeakSet();
    } else if (schemas !== this.lastSchemasRef) {
      this.lastSchemasRef = schemas;
      this.declarations = new WeakSet(schemas.values());
    }
    if (document === undefined) {
      this.activeState = undefined;
      this.current = undefined;
      return;
    }
    let state = this.documents.get(document.lineage);
    if (state === undefined) {
      state = {
        entries: new Map(),
        synthetic: new Map(),
        lastGraphs: undefined,
        lastSchemasRef: schemas,
        subgraphSchemas: new Map(),
        equalSubgraphSchemas: new WeakMap(),
        countedDeclarations: new WeakSet(),
        countedSubgraphTypes: new Set(),
        perGraph: new Map(),
        valuesOwners: new WeakMap(),
        idOwners: new Map(),
      };
      this.documents.set(document.lineage, state);
    }
    this.activeState = state;
    this.current = state.entries;
    if (state.lastSchemasRef !== schemas) {
      state.lastSchemasRef = schemas;
      state.subgraphSchemas.clear();
      state.equalSubgraphSchemas = new WeakMap();
    }

    if (state.lastGraphs !== document.graphs) {
      state.synthetic.clear();
      state.subgraphSchemas.clear();
      state.equalSubgraphSchemas = new WeakMap();
      for (const subgraphType of [...state.countedSubgraphTypes]) {
        const defId = subgraphType.startsWith("#")
          ? subgraphType.slice(1)
          : undefined;
        if (
          defId !== undefined &&
          state.perGraph.get(defId)?.def !== document.graphs[defId]
        ) {
          state.countedSubgraphTypes.delete(subgraphType);
        }
      }
      const addValuesOwner = (values: object, key: string): void => {
        const prev = state!.valuesOwners.get(values);
        state!.valuesOwners.set(
          values,
          prev === undefined ? [key] : [...prev, key],
        );
      };
      const removeValuesOwner = (values: object, key: string): void => {
        const prev = state!.valuesOwners.get(values);
        if (prev === undefined) return;
        const next = prev.filter((item) => item !== key);
        if (next.length === 0) state!.valuesOwners.delete(values);
        else state!.valuesOwners.set(values, next);
      };
      const addIdOwner = (id: string, key: string): void => {
        const prev = state!.idOwners.get(id);
        state!.idOwners.set(id, prev === undefined ? [key] : [...prev, key]);
      };
      const removeIdOwner = (id: string, key: string): void => {
        const prev = state!.idOwners.get(id);
        if (prev === undefined) return;
        const next = prev.filter((item) => item !== key);
        if (next.length === 0) state!.idOwners.delete(id);
        else state!.idOwners.set(id, next);
      };

      for (const [graphId, prevGraph] of state.perGraph) {
        if (!Object.hasOwn(document.graphs, graphId)) {
          for (const [nodeId, prevEntry] of prevGraph.byId) {
            state.entries.delete(prevEntry.key);
            removeValuesOwner(prevEntry.node.values, prevEntry.key);
            removeIdOwner(nodeId, prevEntry.key);
          }
          state.perGraph.delete(graphId);
        }
      }

      for (const graph of Object.values(document.graphs)) {
        const prevGraph = state.perGraph.get(graph.id);
        if (prevGraph?.def === graph) continue;
        const nextById = new Map<
          string,
          { readonly node: (typeof graph.nodes)[string]; readonly key: string }
        >();
        if (prevGraph !== undefined) {
          for (const [nodeId, prevEntry] of prevGraph.byId) {
            if (!Object.hasOwn(graph.nodes, nodeId)) {
              state.entries.delete(prevEntry.key);
              removeValuesOwner(prevEntry.node.values, prevEntry.key);
              removeIdOwner(nodeId, prevEntry.key);
            }
          }
        }
        for (const node of Object.values(graph.nodes)) {
          const prevEntry = prevGraph?.byId.get(node.id);
          if (prevEntry !== undefined && prevEntry.node === node) {
            nextById.set(node.id, prevEntry);
            continue;
          }
          const key = prevEntry?.key ?? JSON.stringify([graph.id, node.id]);
          if (prevEntry === undefined) {
            addValuesOwner(node.values, key);
            addIdOwner(node.id, key);
          } else if (prevEntry.node.values !== node.values) {
            removeValuesOwner(prevEntry.node.values, key);
            addValuesOwner(node.values, key);
          }
          const source = interfaceStateOf(node);
          const retained = state.entries.get(key);
          if (
            retained === undefined ||
            !sameInterfaceInput(retained.source, source)
          ) {
            state.entries.set(key, { source, questions: new Map() });
          }
          nextById.set(node.id, { node, key });
        }
        state.perGraph.set(graph.id, { def: graph, byId: nextById });
      }
      state.lastGraphs = document.graphs;
    }

    if (this.compare) {
      const freshValues = new WeakMap<object, string | undefined>();
      const freshIds = new Map<string, string | undefined>();
      const freshLive = new Set<string>();
      for (const graph of Object.values(document.graphs)) {
        for (const node of Object.values(graph.nodes)) {
          const key = JSON.stringify([graph.id, node.id]);
          freshLive.add(key);
          freshValues.set(
            node.values,
            freshValues.has(node.values) ? undefined : key,
          );
          freshIds.set(node.id, freshIds.has(node.id) ? undefined : key);
          const retained = state.entries.get(key);
          if (
            retained === undefined ||
            !sameInterfaceInput(retained.source, interfaceStateOf(node))
          ) {
            throw new Error(
              `Incremental ElaborationMemory state differs for ${key}`,
            );
          }
        }
      }
      if (state.entries.size !== freshLive.size) {
        throw new Error(
          `Incremental ElaborationMemory size ${state.entries.size} differs from ${freshLive.size}`,
        );
      }
      for (const graph of Object.values(document.graphs)) {
        for (const node of Object.values(graph.nodes)) {
          const vOwners = state.valuesOwners.get(node.values);
          const actualV = vOwners?.length === 1 ? vOwners[0] : undefined;
          if (actualV !== freshValues.get(node.values)) {
            throw new Error(
              `Incremental ElaborationMemory values owner differs for ${graph.id}/${node.id}`,
            );
          }
          const iOwners = state.idOwners.get(node.id);
          const actualI = iOwners?.length === 1 ? iOwners[0] : undefined;
          if (actualI !== freshIds.get(node.id)) {
            throw new Error(
              `Incremental ElaborationMemory id owner differs for ${graph.id}/${node.id}`,
            );
          }
        }
      }
    }
  }

  release(lineage: string): void {
    if (this.activeState === this.documents.get(lineage)) {
      this.activeState = undefined;
      this.current = undefined;
      this.lastSchemasRef = undefined;
      this.declarations = new WeakSet();
      this.unowned = new WeakMap();
    }
    this.documents.delete(lineage);
  }

  dispose(): void {
    this.documents.clear();
    this.equalSchemas = new WeakMap();
    this.activeState = undefined;
    this.current = undefined;
    this.lastSchemasRef = undefined;
    this.declarations = new WeakSet();
    this.unowned = new WeakMap();
    if (interfaceMemory === this) interfaceMemory = undefined;
  }

  canonicalSubgraphSchema(schema: NodeSchema): NodeSchema {
    const state = this.activeState;
    if (state === undefined) return schema;
    const direct = state.equalSubgraphSchemas.get(schema);
    if (direct !== undefined) return direct;
    const bucket = state.subgraphSchemas.get(schema.type);
    if (bucket === undefined) {
      state.subgraphSchemas.set(schema.type, [schema]);
      state.equalSubgraphSchemas.set(schema, schema);
      return schema;
    }
    const match = bucket.find(
      (candidate) =>
        candidate === schema || sameInterfaceInput(candidate, schema),
    );
    if (match !== undefined) {
      state.equalSubgraphSchemas.set(schema, match);
      return match;
    }
    bucket.push(schema);
    state.equalSubgraphSchemas.set(schema, schema);
    return schema;
  }

  noteDeclarationRead(countedTarget: NodeSchema, isSubgraph: boolean): boolean {
    const state = this.activeState;
    if (state === undefined) return false;
    if (isSubgraph) {
      if (state.countedSubgraphTypes.has(countedTarget.type)) return true;
      state.countedSubgraphTypes.add(countedTarget.type);
      state.countedDeclarations.add(countedTarget);
      noteWork("declarationReads");
      return true;
    }
    if (state.countedDeclarations.has(countedTarget)) return true;
    state.countedDeclarations.add(countedTarget);
    noteWork("declarationReads");
    return true;
  }

  evaluate(
    schema: NodeSchema,
    node: InterfaceNode,
    connectivity: Connectivity,
    options: ElaborateOptions,
  ): ElaboratedInterface {
    if (options.inputContext !== undefined) {
      this.counts.evaluated++;
      this.counts.inherited++;
      return elaborateUnremembered(schema, node, connectivity, options);
    }
    const vOwners = this.activeState?.valuesOwners.get(node.values);
    const iOwners =
      node.id === undefined
        ? undefined
        : this.activeState?.idOwners.get(node.id);
    let owner =
      (vOwners?.length === 1 ? vOwners[0] : undefined) ??
      (iOwners?.length === 1 ? iOwners[0] : undefined);
    let questions =
      owner === undefined ? undefined : this.current?.get(owner)?.questions;
    let isSynthetic = false;
    if (questions === undefined) {
      isSynthetic = true;
      this.counts.unowned++;
      if (this.activeState !== undefined) {
        const syntheticKey = JSON.stringify([node.id ?? "", schema.type]);
        let syntheticQuestions = this.activeState.synthetic.get(syntheticKey);
        if (syntheticQuestions === undefined) {
          syntheticQuestions = new Map();
          this.activeState.synthetic.set(syntheticKey, syntheticQuestions);
        }
        owner = `synthetic:${syntheticKey}`;
        questions = syntheticQuestions;
      } else {
        let transient = this.unowned.get(node.values);
        if (transient === undefined) {
          transient = {
            key: `unowned:${++this.nextUnowned}`,
            questions: new Map(),
          };
          this.unowned.set(node.values, transient);
        }
        owner = transient.key;
        questions = transient.questions;
      }
    }
    const problemKey =
      options.problemRows !== undefined && options.problemRows.size > 0
        ? [...options.problemRows].sort()
        : null;
    const hypothetical =
      options.hypotheticalChoices !== undefined &&
      Object.keys(options.hypotheticalChoices).length > 0
        ? options.hypotheticalChoices
        : undefined;
    const plain: Record<string, unknown> = {
      locale: activeLocale.get().tag,
      ...(options.budget === undefined ? {} : { budget: options.budget }),
      ...(hypothetical === undefined
        ? {}
        : { hypotheticalChoices: hypothetical }),
    };
    for (const [name, value] of Object.entries(options)) {
      if (
        !Object.hasOwn(interfaceOptions, name) ||
        value === undefined ||
        typeof value === "function"
      )
        continue;
      if (
        name === "promoteGhosts" ||
        name === "includeDormant" ||
        name === "inputPort" ||
        name === "problemRows" ||
        name === "formulaContexts" ||
        name === "nodeId" ||
        name === "listCountValues" ||
        name === "budget" ||
        name === "hypotheticalChoices" ||
        name === "inputContext"
      )
        continue;
      plain[name] = value;
    }
    // Declared and consumer-resolved schemas answer different questions for the same node.
    const key = JSON.stringify([
      schema.type,
      this.declarations.has(schema),
      plain["locale"],
      options.promoteGhosts ?? true,
      options.includeDormant ?? false,
      options.inputPort ?? null,
      problemKey,
    ]);
    const request = JSON.stringify([owner, key]);
    if (this.reading.has(request)) {
      this.counts.evaluated++;
      this.counts.reentrant++;
      return elaborateUnremembered(schema, node, connectivity, options);
    }
    this.reading.add(request);
    try {
      return this.remember(
        questions,
        schema,
        node,
        connectivity,
        options,
        plain,
        key,
        request,
        isSynthetic,
      );
    } finally {
      this.reading.delete(request);
    }
  }

  private remember(
    entries: Map<string, RememberedInterface[]>,
    schema: NodeSchema,
    node: InterfaceNode,
    connectivity: Connectivity,
    options: ElaborateOptions,
    plain: Record<string, unknown>,
    key: string,
    request: string,
    isSynthetic: boolean,
  ): ElaboratedInterface {
    const storedNode = interfaceStateOf(node);
    const readCurrent = (
      origin: InterfaceRead["source"],
      name: string,
      args: readonly unknown[],
    ): unknown => {
      if (origin === "connectivity") {
        switch (name) {
          case "isInputConnected":
            return connectivity.isInputConnected(args[0] as string);
          case "isOutputConnected":
            return connectivity.isOutputConnected(
              args[0] as string,
              args[1] as "port" | "tap" | undefined,
            );
          case "isWidgetTapConnected":
            return (
              connectivity.isWidgetTapConnected?.(args[0] as string) ?? false
            );
          case "isInputBound":
            return connectivity.isInputBound?.(args[0] as string) ?? false;
          case "inputPorts":
            return connectivity.inputPorts?.() ?? [];
          case "outputPorts":
            return connectivity.outputPorts?.() ?? [];
          default:
            return (
              connectivity[name as keyof Connectivity] as
                | ((...a: readonly unknown[]) => unknown)
                | undefined
            )?.(...args);
        }
      }
      switch (name) {
        case "nodeId":
          return options.nodeId;
        case "hasLookupAnswers":
          return options.lookupAnswers !== undefined;
        case "listCountValue":
          return options.listCountValues?.[args[0] as string];
        default:
          return (
            options[name as keyof ElaborateOptions] as
              | ((...a: readonly unknown[]) => unknown)
              | undefined
          )?.(...args);
      }
    };
    const readsMatch = (reads: readonly InterfaceRead[]): boolean =>
      reads.every((read) =>
        sameInterfaceInput(
          read.answer,
          readCurrent(read.source, read.name, read.args),
        ),
      );
    const matchesSchema = (candidate: RememberedInterface): boolean => {
      const ok =
        candidate.schema === schema ||
        this.equalSchemas.get(candidate.schema)?.has(schema) === true ||
        sameInterfaceInput(candidate.schema, schema);
      if (ok && candidate.schema !== schema) {
        let equivalents = this.equalSchemas.get(candidate.schema);
        if (equivalents === undefined)
          this.equalSchemas.set(
            candidate.schema,
            (equivalents = new WeakSet()),
          );
        equivalents.add(schema);
      }
      return ok;
    };
    const bucket = entries.get(key);
    const previous = bucket?.find(
      (candidate) =>
        matchesSchema(candidate) &&
        sameInterfaceInput(candidate.node, storedNode) &&
        sameInterfaceInput(candidate.options, plain) &&
        readsMatch(candidate.reads),
    );
    const reads: InterfaceRead[] = [];
    const byOriginAndName = new Map<
      string,
      Map<string | undefined, InterfaceRead[]>
    >();
    const recordCall = (
      origin: InterfaceRead["source"],
      name: string,
      args: readonly unknown[],
    ): unknown => {
      if (comparingPreparedDeclaration) {
        const existing = byOriginAndName
          .get(`${origin}.${name}`)
          ?.get(typeof args[0] === "string" ? args[0] : undefined)
          ?.find((read) => sameInterfaceInput(read.args, args));
        return existing !== undefined
          ? existing.answer
          : readCurrent(origin, name, args);
      }
      const answer = readCurrent(origin, name, args);
      const slotKey = `${origin}.${name}`;
      let byFirst = byOriginAndName.get(slotKey);
      if (byFirst === undefined)
        byOriginAndName.set(slotKey, (byFirst = new Map()));
      const first = typeof args[0] === "string" ? args[0] : undefined;
      let matching = byFirst.get(first);
      if (matching === undefined) byFirst.set(first, (matching = []));
      if (!matching.some((read) => sameInterfaceInput(read.args, args))) {
        const read: InterfaceRead = { source: origin, name, args, answer };
        reads.push(read);
        matching.push(read);
      }
      return answer;
    };
    const recordedConnectivity: Connectivity = {
      isInputConnected: (port) =>
        recordCall("connectivity", "isInputConnected", [port]) as boolean,
      isOutputConnected: (port, kind) =>
        recordCall(
          "connectivity",
          "isOutputConnected",
          kind === undefined ? [port] : [port, kind],
        ) as boolean,
      isWidgetTapConnected: (port) =>
        recordCall("connectivity", "isWidgetTapConnected", [port]) as boolean,
      isInputBound: (port) =>
        recordCall("connectivity", "isInputBound", [port]) as boolean,
      inputPorts: () =>
        recordCall("connectivity", "inputPorts", []) as readonly string[],
      outputPorts: () =>
        recordCall("connectivity", "outputPorts", []) as readonly string[],
    };
    const buildRecordedOptions = (
      contexts: Map<string, FormulaContext>,
    ): ElaborateOptions => {
      const lookupWrapper = (
        ...args: Parameters<NonNullable<ElaborateOptions["lookupAnswers"]>>
      ) =>
        recordCall("options", "lookupAnswers", args) as ReturnType<
          NonNullable<ElaborateOptions["lookupAnswers"]>
        >;
      const listCountProxy = new Proxy(
        Object.create(null) as Record<string, number>,
        {
          get: (_target, prop) =>
            typeof prop === "string"
              ? (recordCall("options", "listCountValue", [prop]) as
                  | number
                  | undefined)
              : undefined,
        },
      );
      const recorded: Record<string, unknown> = {
        ...(options.budget === undefined ? {} : { budget: options.budget }),
        ...(options.promoteGhosts === undefined
          ? {}
          : { promoteGhosts: options.promoteGhosts }),
        ...(options.includeDormant === undefined
          ? {}
          : { includeDormant: options.includeDormant }),
        ...(options.inputPort === undefined
          ? {}
          : { inputPort: options.inputPort }),
        ...(options.problemRows === undefined
          ? {}
          : { problemRows: options.problemRows }),
        ...(options.hypotheticalChoices === undefined
          ? {}
          : { hypotheticalChoices: options.hypotheticalChoices }),
        formulaContexts: contexts,
        fileFacts: (digest: string) =>
          recordCall("options", "fileFacts", [digest]),
        inputFacts: (path: string) =>
          recordCall("options", "inputFacts", [path]),
        incomingValue: (path: string) =>
          recordCall("options", "incomingValue", [path]),
        incomingType: (path: string) =>
          recordCall("options", "incomingType", [path]),
        listCountOf: (path: string) =>
          recordCall("options", "listCountOf", [path]),
        incomingCardinality: (...args: readonly unknown[]) =>
          recordCall("options", "incomingCardinality", args),
        upstream: (...args: readonly unknown[]) =>
          recordCall("options", "upstream", args),
      };
      Object.defineProperties(recorded, {
        nodeId: {
          enumerable: true,
          get: () => recordCall("options", "nodeId", []),
        },
        lookupAnswers: {
          enumerable: true,
          get: () =>
            (recordCall("options", "hasLookupAnswers", []) as boolean)
              ? lookupWrapper
              : undefined,
        },
        listCountValues: { enumerable: true, get: () => listCountProxy },
      });
      return recorded as ElaborateOptions;
    };
    let fresh: InterfaceFrame | undefined;
    const compareValue = <T>(read: () => T): T => {
      // Reference calculations must not inherit cached answers or add work counts.
      const wasComparing = comparingInterface;
      comparingInterface = true;
      try {
        return read();
      } finally {
        comparingInterface = wasComparing;
      }
    };
    const evaluateFromNothing = (asComparison: boolean): InterfaceFrame => {
      if (fresh !== undefined) return fresh;
      const contexts = new Map<string, FormulaContext>();
      const compute = () =>
        elaborateUnremembered(
          schema,
          node,
          recordedConnectivity,
          buildRecordedOptions(contexts),
        );
      const result = asComparison ? compareValue(compute) : compute();
      this.counts.evaluated++;
      return (fresh = { result, contexts });
    };
    let entry: RememberedInterface;
    if (previous !== undefined) {
      entry = previous;
      this.counts.hits++;
      if (this.compare) {
        this.counts.compared++;
        const direct = compareValue(() =>
          elaborateUnremembered(schema, node, connectivity, options),
        );
        if (
          !sameInterfaceInput(entry.frame.result, direct) ||
          !sameInterfaceInput(entry.frame, evaluateFromNothing(true))
        ) {
          throw new Error(`Remembered interface differs for ${schema.type}`);
        }
      }
    } else {
      const rawFrame = evaluateFromNothing(false);
      const branches = new Map<object, readonly (string | number)[]>();
      const frame = retainInterface(
        rawFrame,
        branches,
        prepareDeclaration(schema).ownedObjects,
      );
      if (this.compare) {
        const unskippedBranches = new Map<
          object,
          readonly (string | number)[]
        >();
        const unskippedFrame = retainInterface(rawFrame, unskippedBranches);
        if (
          !sameInterfaceInput(frame, unskippedFrame) ||
          branches.size !== unskippedBranches.size ||
          !sameInterfaceInput(
            [...branches.values()],
            [...unskippedBranches.values()],
          )
        ) {
          throw new Error(`Retained interface differs for ${schema.type}`);
        }
      }
      let shared: RememberedInterface | undefined;
      for (const candidates of entries.values()) {
        shared = candidates.find((other) =>
          sameInterfaceInput(frame, other.frame),
        );
        if (shared !== undefined) break;
      }
      const usedFrame = shared?.frame ?? frame;
      const usedBranches = shared?.branches ?? branches;
      const rootKeys = usedBranches.get(usedFrame);
      const resultBranches: ReadonlyMap<object, readonly (string | number)[]> =
        shared?.resultBranches ??
        (rootKeys?.includes("result")
          ? new Map([...usedBranches, [usedFrame, ["result"]]])
          : new Map());
      entry = {
        schema,
        node: structuredClone(storedNode),
        options: plain,
        reads: [...reads],
        frame: usedFrame,
        branches: usedBranches,
        resultBranches,
        deferred: new Map(),
      };
      const kept = isSynthetic
        ? [...(bucket ?? [])]
        : (bucket ?? []).filter((candidate) =>
            sameInterfaceInput(candidate.node, storedNode),
          );
      kept.unshift(entry);
      if (kept.length > 8) kept.length = 8;
      entries.set(key, kept);
    }
    const activeBranches =
      options.formulaContexts === undefined
        ? entry.resultBranches
        : entry.branches;
    const bound =
      activeBranches.size === 0
        ? entry.frame
        : mapInterfaceValues(
            entry.frame,
            (map) => {
              const deferred = map as DeferredValues;
              return new LazyValues<unknown>(deferred, {
                names: deferred.unread,
                read: (name) => {
                  // Late reads use this call's host, never the host that populated the memory.
                  const alreadyReading = this.reading.has(request);
                  this.reading.add(request);
                  try {
                    const remembered = entry.deferred.get(deferred)?.get(name);
                    const reusable =
                      remembered !== undefined && readsMatch(remembered.reads);
                    if (reusable && !this.compare) return remembered.answer;
                    const evalDeferred = () => {
                      let current: unknown = evaluateFromNothing(
                        reusable && this.compare,
                      );
                      for (const step of deferred.path)
                        current =
                          current instanceof Map
                            ? current.get(step)
                            : (current as Record<string, unknown>)[step];
                      return (current as ReadonlyMap<string, unknown>).get(
                        name,
                      );
                    };
                    const answer =
                      reusable && this.compare
                        ? compareValue(evalDeferred)
                        : evalDeferred();
                    if (
                      reusable &&
                      !sameInterfaceInput(remembered.answer, answer)
                    )
                      throw new Error(
                        `Remembered formula value differs for ${schema.type}: ${name}`,
                      );
                    let answers = entry.deferred.get(deferred);
                    if (answers === undefined)
                      entry.deferred.set(deferred, (answers = new Map()));
                    answers.set(name, { answer, reads: [...reads] });
                    return answer;
                  } finally {
                    if (!alreadyReading) this.reading.delete(request);
                  }
                },
              });
            },
            activeBranches,
          );
    if (options.formulaContexts !== undefined) {
      for (const [prefix, context] of bound.contexts)
        if (!options.formulaContexts.has(prefix))
          options.formulaContexts.set(prefix, context);
    }
    return bound.result;
  }
}

/**
 * Elaborate one node's effective interface. Pure and deterministic over
 * (schema, node.values/node.dynamic/node.additionalInputs, connectivity).
 */
export function elaborateInterface(
  schema: NodeSchema,
  node: InterfaceNode,
  connectivity: Connectivity = EMPTY_CONNECTIVITY,
  options: ElaborateOptions = {},
): ElaboratedInterface {
  if (comparingInterface)
    return elaborateUnremembered(schema, node, connectivity, options);
  noteWork("interfaceRequests");
  prepareDeclaration(schema);
  if (interfaceMemory !== undefined)
    return interfaceMemory.evaluate(schema, node, connectivity, options);
  if (taskMemory === undefined) {
    const memory = (taskMemory = new ElaborationMemory());
    queueMicrotask(() => {
      memory.dispose();
      if (taskMemory === memory) taskMemory = undefined;
    });
  }
  return taskMemory.evaluate(schema, node, connectivity, options);
}

const EMPTY_OPTION_ROWS: readonly OptionRow[] = [];
const ASSET_FACT_LIST = [
  "filename",
  "kind",
  "width",
  "height",
  "frames",
  "fps",
  "duration",
  "sizes",
  "clip_count",
  "frame_sizes",
] as const;
type AssetFactItem = (typeof ASSET_FACT_LIST)[number];
type BaseFactSpec =
  | {
      readonly fact: "linked_list" | "selected_variant" | "list_count";
      readonly target: string;
    }
  | { readonly fact: AssetFactItem; readonly target: string };

interface PreparedScopeInfo {
  readonly names: ScopeNames;
  readonly scopeFalse: FormulaScope;
  readonly scopeTrue: FormulaScope;
  readonly valueNames: readonly string[];
  readonly valueSet: ReadonlySet<string>;
  readonly fileDigestNames: readonly string[];
  readonly fileDigestSet: ReadonlySet<string>;
  readonly groupNames: readonly string[];
  readonly baseFactNames: readonly string[];
  readonly baseFactSet: ReadonlySet<string>;
  readonly baseFactMap: ReadonlyMap<string, BaseFactSpec>;
}

class PreparedScopeNode {
  readonly children = new WeakMap<readonly OptionRow[], PreparedScopeNode>();
  private info: PreparedScopeInfo | undefined;
  private readonly formulasFalse = new Map<string, Formula | FormulaRefused>();
  private readonly formulasTrue = new Map<string, Formula | FormulaRefused>();

  constructor(
    private readonly frames: readonly (readonly OptionRow[])[],
    private readonly tables: ReadonlyMap<string, FormulaTableValue>,
    private readonly derived: ReadonlyMap<string, string>,
    private readonly scopeNamesCache: WeakMap<readonly OptionRow[], ScopeNames>,
  ) {}

  ensure(): PreparedScopeInfo {
    if (this.info !== undefined) return this.info;
    const names = framesNamesOf(this.frames, this.scopeNamesCache);
    const scopeFalse: FormulaScope = {
      names: names.names,
      inputs: names.inputs,
      assets: names.assets,
      typeChoices: names.typeChoices,
      tables: this.tables,
      derived: this.derived,
      inMember: false,
    };
    const scopeTrue: FormulaScope = { ...scopeFalse, inMember: true };
    const valueNames: string[] = [];
    const groupNames: string[] = [];
    for (const [name, kind] of names.names) {
      if (kind === "group") groupNames.push(name);
      else if (kind !== "opaque") valueNames.push(name);
    }
    const valueSet = new Set(valueNames);
    const fileDigestSet = new Set([...names.assets, ...names.inputs]);
    const fileDigestNames = [...fileDigestSet];
    const baseFactNames: string[] = [];
    const baseFactMap = new Map<string, BaseFactSpec>();
    const recordFact = (key: string, spec: BaseFactSpec): void => {
      if (!baseFactMap.has(key)) baseFactNames.push(key);
      baseFactMap.set(key, spec);
    };
    for (const target of names.inputs)
      recordFact(`linked_list(${target})`, { fact: "linked_list", target });
    for (const target of names.typeChoices)
      recordFact(`selected_variant(${target})`, {
        fact: "selected_variant",
        target,
      });
    for (const target of names.inputs)
      recordFact(`list_count(${target})`, { fact: "list_count", target });
    for (const target of fileDigestNames) {
      for (const fact of ASSET_FACT_LIST)
        recordFact(`${fact}(${target})`, { fact, target });
    }
    const baseFactSet = new Set(baseFactNames);
    return (this.info = {
      names,
      scopeFalse,
      scopeTrue,
      valueNames,
      valueSet,
      fileDigestNames,
      fileDigestSet,
      groupNames,
      baseFactNames,
      baseFactSet,
      baseFactMap,
    });
  }

  parse(text: string, inMember: boolean): Formula {
    const info = this.ensure();
    const cache = inMember ? this.formulasTrue : this.formulasFalse;
    let compiled = cache.get(text);
    if (compiled === undefined) {
      try {
        compiled = Formula.parse(
          text,
          inMember ? info.scopeTrue : info.scopeFalse,
        );
      } catch (error) {
        if (error instanceof FormulaRefused) {
          cache.set(text, error);
          throw error;
        }
        throw error;
      }
      cache.set(text, compiled);
    }
    if (compiled instanceof FormulaRefused) throw compiled;
    return compiled;
  }
}

interface PreparedChoiceOption {
  readonly option: ChoiceSpec["options"][number];
  readonly liveRows: readonly OptionRow[];
  readonly liveNames: ScopeNames;
  readonly hidden: ReadonlySet<string>;
}

interface PreparedChoice {
  readonly keys: readonly string[];
  readonly keySet: ReadonlySet<string>;
  readonly switched: boolean;
  readonly selectorType: TypeExpr;
  readonly selectorWidget: WidgetSpec;
  readonly shared: ReadonlyMap<string, BodyRow>;
  readonly every: readonly OptionRow[];
  readonly everyNames: ScopeNames;
  readonly optionsByKey: ReadonlyMap<string, PreparedChoiceOption>;
}

interface PreparedDeclaration {
  readonly ownedObjects: WeakSet<object>;
  readonly tables: ReadonlyMap<string, FormulaTableValue>;
  readonly derived: ReadonlyMap<string, string>;
  readonly reservedIds: readonly string[];
  readonly topInputsById: ReadonlyMap<string, InputSpec>;
  readonly scopeNamesCache: WeakMap<readonly OptionRow[], ScopeNames>;
  readonly declaredKeys: WeakMap<ChoiceSpec, readonly string[]>;
  readonly topScopeNode: PreparedScopeNode;
  getScopeRows(list: readonly OptionRow[]): readonly OptionRow[];
  getScopeNames(list: readonly OptionRow[]): ScopeNames;
  getChoice(row: ChoiceSpec): PreparedChoice;
  applyUse(shared: BodyRow, use: UseSpec): BodyRow;
  groupHoldsOutput(row: GroupSpec): boolean;
  getTypeChoiceRows(
    row: TypeChoiceSpec,
    variantKey: string | undefined,
    includeBase: boolean,
  ): readonly BodyRow[];
  getOuterFrames(outer: OuterScope): readonly FormulaFrame[];
  getScopeNode(
    frames: readonly { readonly rows: readonly OptionRow[] }[],
  ): PreparedScopeNode;
}

const preparedDeclarations = new WeakMap<NodeSchema, PreparedDeclaration>();
const countedDeclarations = new WeakSet<NodeSchema>();
let comparingPreparedDeclaration = false;

function markDeclarationOwned(
  root: unknown,
  ownedObjects: WeakSet<object>,
): void {
  const walk = (item: unknown): void => {
    if (item === null || typeof item !== "object" || ownedObjects.has(item))
      return;
    ownedObjects.add(item);
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (item instanceof Map || item instanceof Set) return;
    for (const key of Object.keys(item)) {
      if (key === "source") continue;
      walk((item as Record<string, unknown>)[key]);
    }
  };
  walk(root);
}

function buildPreparedDeclaration(schema: NodeSchema): PreparedDeclaration {
  const ownedObjects = new WeakSet<object>();
  markDeclarationOwned(schema, ownedObjects);
  const tables = formulaTablesOf(schema.tables);
  const derived = new Map(Object.entries(schema.derived ?? {}));
  const scopeRowsCache = new WeakMap<
    readonly OptionRow[],
    readonly OptionRow[]
  >();
  const scopeNamesCache = new WeakMap<readonly OptionRow[], ScopeNames>();
  const declaredKeys = new WeakMap<ChoiceSpec, readonly string[]>();
  const choicesCache = new WeakMap<ChoiceSpec, PreparedChoice>();
  const appliedUses = new WeakMap<BodyRow, WeakMap<UseSpec, BodyRow>>();
  const groupOutputs = new WeakMap<GroupSpec, boolean>();
  const typeChoiceRows = new WeakMap<
    TypeChoiceSpec,
    Map<string, readonly BodyRow[]>
  >();
  const outerFramesCache = new WeakMap<OuterScope, readonly FormulaFrame[]>();

  const getScopeRows = (list: readonly OptionRow[]): readonly OptionRow[] => {
    let rows = scopeRowsCache.get(list);
    if (rows === undefined) {
      rows = scopeRowsOf(list);
      scopeRowsCache.set(list, rows);
    }
    return rows;
  };
  const getScopeNames = (list: readonly OptionRow[]): ScopeNames =>
    scopeNamesOf(list, scopeNamesCache);

  const getChoice = (row: ChoiceSpec): PreparedChoice => {
    let prepared = choicesCache.get(row);
    if (prepared !== undefined) return prepared;
    const keys = row.options.map((option) => option.key);
    const keySet = new Set(keys);
    const startKey = row.required ? (row.default ?? keys[0]) : undefined;
    const switched = isSwitchChoice(row);
    const optionLabel = (optionKey: string): string =>
      row.options.find((option) => option.key === optionKey)?.label ??
      optionKey;
    const selectorType: TypeExpr = {
      kind: "concrete",
      name: switched ? "BOOLEAN" : "COMBO",
    };
    const selectorWidget: WidgetSpec = switched
      ? {
          widgetType: "BOOLEAN",
          options: { labelOn: optionLabel("on"), labelOff: optionLabel("off") },
          default: startKey === "on",
        }
      : {
          widgetType: "COMBO",
          options: {
            options: row.options.map((option) =>
              option.label !== undefined || option.info !== undefined
                ? {
                    value: option.key,
                    ...(option.label !== undefined
                      ? { label: option.label }
                      : {}),
                    ...(option.info !== undefined ? { info: option.info } : {}),
                  }
                : option.key,
            ),
          },
          ...(startKey !== undefined ? { default: startKey } : {}),
        };
    markDeclarationOwned(selectorType, ownedObjects);
    markDeclarationOwned(selectorWidget, ownedObjects);
    const shared = new Map(
      row.shared
        .filter((item) => item.kind !== "row")
        .map((item) => [(item as { id: string }).id, item]),
    );
    const every = choiceScopeRows(row);
    const everyNames = getScopeNames(every);
    const optionsByKey = new Map<string, PreparedChoiceOption>();
    for (const option of row.options) {
      const liveRows = optionRows(row, option.key);
      const liveNames = getScopeNames(liveRows);
      const hidden = new Set<string>();
      for (const name of everyNames.names.keys()) {
        if (!liveNames.names.has(name)) hidden.add(name);
      }
      optionsByKey.set(option.key, { option, liveRows, liveNames, hidden });
    }
    prepared = {
      keys,
      keySet,
      switched,
      selectorType,
      selectorWidget,
      shared,
      every,
      everyNames,
      optionsByKey,
    };
    choicesCache.set(row, prepared);
    return prepared;
  };

  const applyUsePrepared = (shared: BodyRow, use: UseSpec): BodyRow => {
    let byUse = appliedUses.get(shared);
    if (byUse === undefined) appliedUses.set(shared, (byUse = new WeakMap()));
    let placed = byUse.get(use);
    if (placed === undefined) {
      placed = applyUse(shared, use);
      markDeclarationOwned(placed, ownedObjects);
      if (shared.kind === "choice" && placed.kind === "choice") {
        declaredKeys.set(
          placed,
          shared.options.map((option) => option.key),
        );
      }
      byUse.set(use, placed);
    }
    return placed;
  };

  const groupHoldsOutput = (row: GroupSpec): boolean => {
    let cached = groupOutputs.get(row);
    if (cached !== undefined) return cached;
    const holds = (item: OptionRow): boolean => {
      switch (item.kind) {
        case "output":
          return true;
        case "section":
        case "row":
          return item.rows.some(holds);
        case "group":
          return memberRowsOf(item).some(holds);
        case "choice":
          return getChoice(item).every.some(holds);
        case "typeChoice":
          return [
            ...item.rows,
            ...(item.variants ?? []).flatMap((variant) => variant.rows),
          ].some(holds);
        case "described":
          return item.kinds.some((kind) => kind.kind === "output");
        default:
          return false;
      }
    };
    cached = memberRowsOf(row).some(holds);
    groupOutputs.set(row, cached);
    return cached;
  };

  const getTypeChoiceRows = (
    row: TypeChoiceSpec,
    variantKey: string | undefined,
    includeBase: boolean,
  ): readonly BodyRow[] => {
    let byKey = typeChoiceRows.get(row);
    if (byKey === undefined) typeChoiceRows.set(row, (byKey = new Map()));
    const cacheKey = `${includeBase ? "1" : "0"}:${variantKey ?? ""}`;
    let list = byKey.get(cacheKey);
    if (list === undefined) {
      const variantRows =
        variantKey === undefined
          ? []
          : (row.variants?.find((item) => item.key === variantKey)?.rows ?? []);
      list = includeBase ? [...row.rows, ...variantRows] : [...variantRows];
      byKey.set(cacheKey, list);
    }
    return list;
  };

  const getOuterFrames = (outer: OuterScope): readonly FormulaFrame[] => {
    let frames = outerFramesCache.get(outer);
    if (frames === undefined) {
      frames = outer.frames.map((frame) => ({
        prefix: "",
        rows: frame.rows,
        outer: frame.names,
        ...(outer.nodeType !== undefined ? { nodeType: outer.nodeType } : {}),
      }));
      outerFramesCache.set(outer, frames);
    }
    return frames;
  };

  const rootTrie = new PreparedScopeNode([], tables, derived, scopeNamesCache);
  const getScopeNode = (
    frames: readonly { readonly rows: readonly OptionRow[] }[],
  ): PreparedScopeNode => {
    let current = rootTrie;
    const path: (readonly OptionRow[])[] = [];
    for (const frame of frames) {
      path.push(frame.rows);
      let child = current.children.get(frame.rows);
      if (child === undefined) {
        child = new PreparedScopeNode(
          [...path],
          tables,
          derived,
          scopeNamesCache,
        );
        current.children.set(frame.rows, child);
      }
      current = child;
    }
    return current;
  };

  const topRows = getScopeRows(schema.body);
  const reservedIds: string[] = [];
  const topInputsById = new Map<string, InputSpec>();
  for (const row of topRows) {
    if (
      row.kind === "group" ||
      row.kind === "choice" ||
      row.kind === "typeChoice" ||
      row.kind === "described" ||
      row.kind === "state"
    ) {
      reservedIds.push(row.id);
    } else if (row.kind === "input") {
      topInputsById.set(row.id, row);
    }
  }
  const topScopeNode = getScopeNode([{ rows: schema.body }]);
  topScopeNode.ensure();

  const prewarmRows = (list: readonly OptionRow[]): void => {
    for (const row of getScopeRows(list)) {
      if (row.kind === "choice") {
        const choice = getChoice(row);
        prewarmRows(choice.every);
      } else if (row.kind === "group") {
        groupHoldsOutput(row);
        if (row.member !== undefined) prewarmRows(row.member);
      } else if (row.kind === "typeChoice") {
        prewarmRows(row.rows);
        for (const variant of row.variants ?? []) prewarmRows(variant.rows);
      }
    }
  };
  prewarmRows(schema.body);
  for (const rule of schema.validate ?? []) {
    try {
      topScopeNode.parse(rule.check.formula, false);
    } catch (error) {
      if (!(error instanceof FormulaRefused)) throw error;
    }
    if (isFormulaSpec(rule.message)) {
      try {
        topScopeNode.parse(rule.message.formula, false);
      } catch (error) {
        if (!(error instanceof FormulaRefused)) throw error;
      }
    }
  }
  if (isFormulaSpec(schema.titleSuffix)) {
    try {
      topScopeNode.parse(schema.titleSuffix.formula, false);
    } catch (error) {
      if (!(error instanceof FormulaRefused)) throw error;
    }
  }

  return {
    ownedObjects,
    tables,
    derived,
    reservedIds,
    topInputsById,
    scopeNamesCache,
    declaredKeys,
    topScopeNode,
    getScopeRows,
    getScopeNames,
    getChoice,
    applyUse: applyUsePrepared,
    groupHoldsOutput,
    getTypeChoiceRows,
    getOuterFrames,
    getScopeNode,
  };
}

function recordDeclarationRead(rawSchema: NodeSchema): NodeSchema {
  const isSubgraph = rawSchema.source === "subgraph";
  const schema =
    interfaceMemory !== undefined && isSubgraph
      ? interfaceMemory.canonicalSubgraphSchema(rawSchema)
      : rawSchema;
  const baseDeclaration = primitiveBaseDeclarationOf(schema);
  const countedTarget = baseDeclaration ?? schema;
  if (
    !comparingInterface &&
    !comparingPreparedDeclaration &&
    !isUncountedCheck()
  ) {
    const handledByMemory =
      interfaceMemory?.noteDeclarationRead(countedTarget, isSubgraph) ?? false;
    if (!handledByMemory && !countedDeclarations.has(countedTarget)) {
      countedDeclarations.add(countedTarget);
      noteWork("declarationReads");
    }
  }
  return schema;
}

function prepareDeclaration(rawSchema: NodeSchema): PreparedDeclaration {
  const schema = recordDeclarationRead(rawSchema);
  const baseDeclaration = primitiveBaseDeclarationOf(schema);
  if (baseDeclaration !== undefined) prepareDeclaration(baseDeclaration);
  let prepared = preparedDeclarations.get(schema);
  if (prepared === undefined) {
    prepared = buildPreparedDeclaration(schema);
    preparedDeclarations.set(schema, prepared);
  }
  return prepared;
}

function elaborateUnremembered(
  schema: NodeSchema,
  node: InterfaceNode,
  connectivity: Connectivity,
  options: ElaborateOptions,
): ElaboratedInterface {
  if (!comparingInterface) noteWork("interfacesFromNothing");
  const prepared = prepareDeclaration(schema);
  const result = elaborateWithPrepared(
    schema,
    node,
    connectivity,
    options,
    prepared,
  );
  if (
    !comparingPreparedDeclaration &&
    !comparingInterface &&
    typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
    __DINKSTER_COMPARE_INTERFACES__
  ) {
    const wasComparing = comparingPreparedDeclaration;
    comparingPreparedDeclaration = true;
    try {
      const freshContexts =
        options.formulaContexts === undefined
          ? undefined
          : new Map<string, FormulaContext>();
      const freshOptions: ElaborateOptions =
        freshContexts === undefined
          ? options
          : Object.create(options, {
              formulaContexts: {
                value: freshContexts,
                enumerable: true,
                configurable: true,
                writable: true,
              },
            });
      const fresh = uncounted(() =>
        elaborateWithPrepared(
          schema,
          node,
          connectivity,
          freshOptions,
          undefined,
        ),
      );
      if (
        !sameInterfaceInput(result, fresh) ||
        (freshContexts !== undefined &&
          !sameInterfaceInput(options.formulaContexts, freshContexts))
      ) {
        throw new Error(
          `Prepared declaration interface differs for ${schema.type}`,
        );
      }
    } finally {
      comparingPreparedDeclaration = wasComparing;
    }
  }
  return result;
}

function elaborateWithPrepared(
  schema: NodeSchema,
  node: InterfaceNode,
  connectivity: Connectivity,
  options: ElaborateOptions,
  prepared: PreparedDeclaration | undefined,
): ElaboratedInterface {
  // A formula may read a choice the walk has not reached yet, such as a led
  // choice declared later. Such a read takes the key the previous pass
  // settled, and the passes repeat until every key read is the key settled,
  // so declaration order does not change the result.
  const first = settle(schema, node, connectivity, options, prepared);
  // A problem elaboration itself finds on a hidden row shows that row: once
  // more with it among the problem rows. Hidden rows are elaborated either
  // way, so that pass finds the same problems.
  const known = options.problemRows ?? new Set<string>();
  const found = [...first.problems].filter((path) => !known.has(path));
  if (!first.hid || found.length === 0) return first.elaborated;
  return settle(
    schema,
    node,
    connectivity,
    { ...options, problemRows: new Set([...known, ...found]) },
    prepared,
  ).elaborated;
}

function settle(
  schema: NodeSchema,
  node: Pick<NodeData, "values" | "dynamic" | "additionalInputs" | "region">,
  connectivity: Connectivity,
  options: ElaborateOptions,
  prepared: PreparedDeclaration | undefined,
): {
  readonly elaborated: ElaboratedInterface;
  readonly problems: ReadonlySet<string>;
  readonly hid: boolean;
} {
  // The values in use of automatic fields settle the same way as the keys: a
  // count or a leader reads the values the previous pass worked out.
  let settled: ReadonlyMap<string, string | null> = new Map();
  let inUse: ReadonlyMap<string, Json | Unknown> = new Map();
  let lookups: ReadonlyMap<string, ReadonlySet<LookupSite>> = new Map();
  for (let pass = 1; ; pass++) {
    const result = elaboratePass(
      schema,
      node,
      connectivity,
      options,
      settled,
      inUse,
      lookups,
      prepared,
    );
    const unsettled = [...result.early].filter(
      (path) =>
        (result.chosen.get(path) ?? null) !== (settled.get(path) ?? null),
    );
    if (
      unsettled.length === 0 &&
      (sameInUse(result.inUse, inUse) || pass === MAX_CHOICE_PASSES)
    )
      return result;
    if (pass === MAX_CHOICE_PASSES) {
      return {
        ...result,
        elaborated: {
          ...result.elaborated,
          diagnostics: [
            ...result.elaborated.diagnostics,
            diag(
              "error",
              "schema",
              "elab.choice.unsettled",
              `${schema.type}: the keys of ${unsettled.map((path) => `'${path}'`).join(", ")} depend on each other and never settle`,
            ),
          ],
        },
      };
    }
    settled = result.chosen;
    inUse = result.inUse;
    lookups = result.lookups;
  }
}

function elaboratePass(
  schema: NodeSchema,
  node: Pick<NodeData, "values" | "dynamic" | "additionalInputs" | "region">,
  connectivity: Connectivity,
  options: ElaborateOptions,
  settled: ReadonlyMap<string, string | null>,
  previousInUse: ReadonlyMap<string, Json | Unknown>,
  previousLookups: ReadonlyMap<string, ReadonlySet<LookupSite>>,
  prepared?: PreparedDeclaration,
): {
  readonly elaborated: ElaboratedInterface;
  readonly chosen: ReadonlyMap<string, string | null>;
  readonly early: ReadonlySet<string>;
  readonly inUse: ReadonlyMap<string, Json | Unknown>;
  readonly lookups: ReadonlyMap<string, ReadonlySet<LookupSite>>;
  /** Rows this pass reported a problem on, and whether it hid any row. */
  readonly problems: ReadonlySet<string>;
  readonly hid: boolean;
} {
  const budget: ElabBudget = { ...DEFAULT_ELAB_BUDGET, ...options.budget };
  const view = options.promoteGhosts ?? true;
  const census = options.includeDormant ?? false;
  const items: ElaboratedItem[] = [];
  /** Flattened ids of state rows, which a formula reads but the user does not edit as fields. */
  const statePaths = new Set<string>();
  const outputMembers: Record<string, string[]> = {};
  const mirrorMembers: Record<string, string[]> = {};
  const countPathConditions: Record<string, readonly ScopedFormula[]> = {};
  const choices: Record<string, string> = {};
  const unstoredChoices: Record<string, string> = {};
  const unstoredRecordSelections: Record<string, string> = {};
  const unstoredMinimums: Record<string, MaterializeFrame> = {};
  const constructs = new Set<string>();
  const groupPaths = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  const emittedInputs = new Set<string>();
  /** What a formula reads for each emitted input with nothing stored, from the spec compile sends it by. */
  const unsetReads = new Map<string, unknown>();
  const formulaDefaults = new Map<string, unknown>();
  const formulaGroups = new Map<string, readonly string[]>();
  const emittedOutputs = new Set<string>();
  // A dormant census visits every option and variant, so a row they share, or
  // a row id two variants both declare, is emitted once per visit. Only rows
  // in the chosen interface must have unique ids.
  const activeInputs = new Set<string>();
  const activeOutputs = new Set<string>();
  const claim = (
    emitted: Set<string>,
    active: Set<string>,
    path: string,
    scope: Scope,
  ): boolean => {
    if (!scope.dormant) {
      if (active.has(path)) return false;
      active.add(path);
    }
    emitted.add(path);
    return true;
  };
  const readState = new Set<string>();
  const tables =
    prepared !== undefined ? prepared.tables : formulaTablesOf(schema.tables);
  const derived =
    prepared !== undefined
      ? prepared.derived
      : new Map(Object.entries(schema.derived ?? {}));
  const getScopeRows = (list: readonly OptionRow[]): readonly OptionRow[] =>
    prepared !== undefined ? prepared.getScopeRows(list) : scopeRowsOf(list);
  /** Choice keys this elaboration settled, which formulas read before the run stores them. */
  const chosen = new Map<string, string | null>();
  let chosenRevision = 0;
  let cachedDefaultsRevision = -1;
  let cachedDefaults = new Map<string, unknown>();
  let cachedGroups = new Map<string, GroupSpec>();
  /** Choices a formula read before the walk settled them. */
  const early = new Set<string>();
  /** The key of a choice the walk has not settled: the stored one, else the previous pass's. */
  const unsettledKey = (path: string): string | null | undefined => {
    const selected = stateOf(path)?.selected;
    if (selected !== undefined) return selected;
    if (options.inputContext?.choices?.[path] !== undefined)
      return options.inputContext.choices[path];
    early.add(path);
    return settled.get(path);
  };
  /** Every key of the shared choice a Use narrowed with `only`, by the narrowed row. */
  const declaredKeys =
    prepared !== undefined
      ? prepared.declaredKeys
      : new WeakMap<ChoiceSpec, readonly string[]>();
  /** Choices already reported for a stored key their place does not offer, by diagnostic index. */
  const unknownChoices = new Map<
    string,
    { readonly index: number; readonly dormant: boolean }
  >();
  let depth = 0;
  let membersVisited = 0;
  let halted = false;

  /** Rows this pass reported a problem on. */
  const problems = new Set<string>();
  let hid = false;
  const report = (
    code: string,
    message: string,
    port?: string,
    severity: "error" | "warning" = "error",
    data?: Readonly<Record<string, unknown>>,
  ): void => {
    if (port !== undefined) problems.add(port);
    diagnostics.push(
      diag(severity, "schema", code, `${schema.type}: ${message}`, {
        ...(data !== undefined ? { data } : {}),
        ...(options.nodeId !== undefined && port !== undefined
          ? { anchor: { port: { node: options.nodeId, port: asPortId(port) } } }
          : {}),
      }),
    );
  };
  const exhaust = (code: string, message: string): void => {
    if (halted) return;
    halted = true;
    report(code, message);
  };
  const stateOf = (path: string): DynamicPortState | undefined => {
    readState.add(path);
    return node.dynamic?.[path];
  };
  const linked = (path: string): boolean => connectivity.isInputConnected(path);
  const stored = (path: string): boolean =>
    Object.hasOwn(node.values, path) || linked(path);

  const push = (item: ElaboratedItem): boolean => {
    if (halted) return false;
    if (
      options.inputPort !== undefined &&
      (item.kind !== "input" || item.address.port !== options.inputPort)
    )
      return true;
    if (items.length >= budget.maxItems) {
      exhaust(
        "elab.budget.items",
        `elaborated interface exceeds ${budget.maxItems} items; elaboration stopped`,
      );
      return false;
    }
    items.push(item);
    return true;
  };

  // -- Formulas (a group's count and a choice's leader) ----------------------

  /** The value a formula reads for one flattened id, and whether a wire feeds it. */
  const valueFor = (
    path: string,
    kind: FormulaNameKind,
    fallback: unknown,
  ): FormulaValue | Unknown => {
    if (chosen.has(path)) return chosen.get(path)!;
    const count = options.listCountValues?.[path];
    if (count !== undefined) return formulaValueOf(count, kind);
    if (kind === "choice") {
      const key = unsettledKey(path);
      if (key !== undefined) return key;
    }
    if (linked(path)) {
      const value = options.incomingValue?.(path);
      return value === undefined ? UNKNOWN : formulaValueOf(value, kind);
    }
    if (!Object.hasOwn(node.values, path)) {
      const automatic = automaticInUse(path);
      if (automatic !== undefined)
        return automatic === UNKNOWN
          ? UNKNOWN
          : formulaValueOf(automatic, kind);
    }
    // A field already emitted reads what compile sends for its elaborated
    // spec; one read before the walk reaches it reads its declaration.
    const unset = unsetReads.has(path) ? unsetReads.get(path) : fallback;
    const raw = Object.hasOwn(node.values, path) ? node.values[path] : unset;
    // A field the run is sent nothing for, or that stores the null clearing
    // stores with nothing else to read, is empty: nothing is chosen yet.
    if (
      (raw === undefined || raw === null) &&
      (unset === undefined || unset === null)
    )
      readEmpty = path;
    return formulaValueOf(raw, kind);
  };

  // -- Automatic values -------------------------------------------------------

  /** Fields that declare `automatic` with nothing stored and no wire, and the scope each sits in. */
  const sites = new Map<
    string,
    { readonly row: InputSpec; readonly scope: Scope }
  >();
  /** Fields that declare `automatic` and hold a fixed value, worked out for what emptying them would give. */
  const fixedSites = new Map<
    string,
    { readonly row: InputSpec; readonly scope: Scope }
  >();
  const outcomes = new Map<string, AutomaticState>();
  const formulaLookups = new Map<string, ReadonlySet<LookupSite>>();
  const lookupDependencies = new Set<LookupSite>();
  const rowLookupDependencies: Record<string, readonly LookupSite[]> =
    Object.create(null);
  let readingLookups: Set<LookupSite> | undefined;
  const useLookups = (sites: Iterable<LookupSite>): void => {
    const target = readingLookups ?? lookupDependencies;
    for (const site of sites) target.add(site);
  };
  const lookupOrigin = (scope: Scope): { readonly nodeType?: string } => {
    const nodeType = scope.formulaFrames.find(
      (frame) => frame.nodeType !== undefined,
    )?.nodeType;
    return nodeType === undefined ? {} : { nodeType };
  };
  const working = new Set<string>();
  /** Set once the walk has found every site: formulas then work sites out as they read them. */
  let resolving = false;
  /** Set when a formula read an automatic field that is still waiting on its lookup. */
  let readWaiting = false;
  /** The last field a formula read that is empty, with nothing chosen and no default. */
  let readEmpty: string | undefined;
  let readFactUnavailable = false;
  let readFactPending = false;

  /**
   * What a formula reads for an automatic field with nothing stored: its
   * worked-out value, its default when it cannot be worked out, unknown
   * while its lookup waits or when reading it goes round in a circle.
   * Undefined for any other field.
   */
  const automaticInUse = (path: string): Json | Unknown | undefined => {
    const inherited = options.inputContext?.items.find(
      (item) => item.kind === "input" && item.address.port === path,
    );
    if (inherited?.kind === "input" && inherited.automatic !== undefined)
      return waiting(inherited.automatic) ? UNKNOWN : inherited.automatic.value;
    if (!resolving) {
      useLookups(previousLookups.get(path) ?? []);
      return previousInUse.get(path);
    }
    if (!sites.has(path)) return undefined;
    const outcome = automaticOutcome(path);
    if (outcome === undefined) return UNKNOWN;
    if (!waiting(outcome)) return outcome.value;
    readWaiting = true;
    if (outcome.reason === "argument-empty") readEmpty = outcome.waitingFor;
    return UNKNOWN;
  };

  const automaticOutcome = (path: string): AutomaticState | undefined => {
    const known = outcomes.get(path);
    if (known !== undefined) {
      for (const site of formulaLookups.get(path) ?? [])
        readingLookups?.add(site);
      return known;
    }
    if (working.has(path)) return undefined;
    working.add(path);
    const outer = readWaiting;
    const outerEmpty = readEmpty;
    const outerFactPending = readFactPending;
    const outerFactUnavailable = readFactUnavailable;
    const outerLookups = readingLookups;
    const dependencies = new Set<LookupSite>();
    readingLookups = dependencies;
    try {
      const outcome = workOutAutomatic(sites.get(path)!);
      outcomes.set(path, outcome);
      return outcome;
    } finally {
      working.delete(path);
      readWaiting = outer;
      readEmpty = outerEmpty;
      readFactPending = outerFactPending;
      readFactUnavailable = outerFactUnavailable;
      formulaLookups.set(path, dependencies);
      readingLookups = outerLookups;
      for (const site of dependencies) readingLookups?.add(site);
    }
  };

  const workOutAutomatic = ({
    row,
    scope,
  }: {
    readonly row: InputSpec;
    readonly scope: Scope;
  }): AutomaticState => {
    const automatic = row.automatic!;
    if (isUpstreamSpec(automatic)) {
      // Nothing found leaves the row with no automatic state and no warning; the run is sent nothing for it.
      const found = options.upstream?.(automatic.input, automatic.upstream);
      return found === undefined
        ? { value: null, state: "not-known" }
        : { value: found, state: "worked-out" };
    }
    const fallback = (readWhenUnset(row) ?? null) as Json;
    const kind = automaticKindOf(row.type);
    const standIn = (
      reason: AutomaticReason,
      call?: LookupCallSpec,
    ): AutomaticState => ({
      value: fallback,
      state: "default",
      reason,
      ...(call !== undefined ? { call } : {}),
    });
    if (kind === undefined) return standIn("wrong-type");
    let found: FormulaValue | Json;
    let call: LookupCallSpec | undefined;
    let kept: AutomaticState["kept"];
    if (isLookupSpec(automatic)) {
      const args: Json[] = [];
      for (const argument of automatic.args) {
        // A file field with no file picked waits for one quietly; one fed by
        // a wire can never be known here and gives the default, as a run does.
        const file = fileArgument(argument, scope);
        if (file !== undefined) {
          if (file.value === UNKNOWN) return standIn("argument-unknown");
          if (file.value === null)
            return {
              value: fallback,
              state: "not-known",
              reason: "argument-empty",
              ...(file.path === undefined ? {} : { waitingFor: file.path }),
            };
          args.push(file.value);
          continue;
        }
        readWaiting = false;
        readEmpty = undefined;
        const text = typeof argument === "string" ? argument : argument.formula;
        const outcome = evaluate(text, scope);
        // An argument that reads another automatic field still waiting on
        // its lookup waits too, without a warning. One that can never be
        // known here, such as a wired input, gives the default, as a run does.
        if (outcome.kind === "unknown" && readWaiting)
          return {
            value: fallback,
            state: "not-known",
            reason: "argument-unknown",
          };
        // A lookup takes no None argument, so none is sent. One that is None
        // because it reads a field left empty waits for that field quietly;
        // a stored value that does not fit warns.
        if (
          outcome.kind === "value" &&
          outcome.value === null &&
          readEmpty !== undefined
        ) {
          const field = PLAIN_NAME.test(text) ? readEmpty : undefined;
          return {
            value: fallback,
            state: "not-known",
            reason: "argument-empty",
            ...(field === undefined ? {} : { waitingFor: field }),
          };
        }
        if (outcome.kind !== "value" || outcome.value === null)
          return standIn("argument-unknown");
        const value = outcome.value;
        args.push(
          Array.isArray(value)
            ? value.map((item) =>
                typeof item === "bigint" ? Number(item) : item,
              )
            : typeof value === "bigint"
              ? Number(value)
              : (value as Json),
        );
      }
      call = { lookup: automatic.lookup, args, ...lookupOrigin(scope) };
      readingLookups?.add({ call, accepts: "any" });
      const held = options.lookupAnswers?.(call.lookup, call.args);
      // The last answer stands while a newer one loads, after a refresh
      // failed or while the budget is spent. With none, the field waits on
      // the call; offline, paused or before a file is checked nothing is
      // under way, which is no failure of the lookup.
      if (held !== undefined && "answer" in held && held.answer !== undefined) {
        found = held.answer;
        if (held.state === "stale" || held.state === "paused")
          kept = held.state;
      } else if (
        held?.state === "unavailable" &&
        (held.reason === "offline" || held.reason === "file-unchecked")
      ) {
        return {
          value: fallback,
          state: "not-known",
          reason: held.reason,
          call,
        };
      } else if (held?.state === "paused") {
        return { value: fallback, state: "not-known", reason: "paused", call };
      } else if (held?.state === "unavailable") {
        return standIn(
          held.reason === "timeout" ? "lookup-timeout" : "lookup-failed",
          call,
        );
      } else return { value: fallback, state: "loading", call };
    } else {
      readWaiting = false;
      readEmpty = undefined;
      readFactPending = false;
      readFactUnavailable = false;
      const outcome = evaluate(automatic.formula, scope);
      if (outcome.kind === "unknown" && readEmpty !== undefined)
        return {
          value: fallback,
          state: "not-known",
          reason: "argument-empty",
          waitingFor: readEmpty,
        };
      if (
        outcome.kind === "unknown" &&
        (readFactPending || readWaiting) &&
        !readFactUnavailable &&
        row.automaticFallbackSafe === true
      )
        return { value: null, state: "not-known", reason: "argument-unknown" };
      if (outcome.kind === "unknown") return standIn("unknown");
      if (outcome.kind === "failed") return standIn("failed");
      found = outcome.value;
    }
    const value = automaticValueOf(row, found);
    if (value === undefined) return standIn("wrong-type", call);
    return {
      value,
      state: "worked-out",
      ...(call !== undefined ? { call } : {}),
      ...(kept !== undefined ? { kept } : {}),
    };
  };

  /** Member keys a formula counts for a group: the stored ones, or a count group's own. */
  const membersFor = (path: string): readonly string[] =>
    stateOf(path)?.members ?? [];

  /**
   * Names, as a formula in this scope writes them, of rows under an option
   * that is not chosen: a formula reads them as unknown, with no wire.
   */
  const unchosen = (
    rows: readonly OptionRow[],
    prefix: string,
  ): Set<string> => {
    const hidden = new Set<string>();
    for (const row of getScopeRows(rows)) {
      if (row.kind === "choice") {
        const path = prefix + row.id;
        const key = chosen.has(path) ? chosen.get(path) : unsettledKey(path);
        if (prepared !== undefined) {
          const choice = prepared.getChoice(row);
          const selectedOption =
            key === undefined || key === null
              ? undefined
              : choice.optionsByKey.get(key);
          if (selectedOption === undefined) {
            for (const name of choice.everyNames.names.keys())
              hidden.add(`${row.id}.${name}`);
          } else {
            for (const name of selectedOption.hidden)
              hidden.add(`${row.id}.${name}`);
            for (const name of unchosen(selectedOption.liveRows, `${path}.`))
              hidden.add(`${row.id}.${name}`);
          }
        } else {
          const live =
            key === undefined || key === null ? [] : optionRows(row, key);
          const kept = scopeNamesOf(live).names;
          for (const name of scopeNamesOf(choiceScopeRows(row)).names.keys())
            if (!kept.has(name)) hidden.add(`${row.id}.${name}`);
          for (const name of unchosen(live, `${path}.`))
            hidden.add(`${row.id}.${name}`);
        }
      } else if (row.kind === "typeChoice") {
        for (const name of unchosen(row.rows, `${prefix}${row.id}.`))
          hidden.add(`${row.id}.${name}`);
      }
    }
    return hidden;
  };

  /**
   * The default of each field by flattened id, under the chosen options and
   * the members the node stores, with each Use's override, as the engine
   * gives a formula reading a field with nothing stored.
   */
  const defaultsUnder = (
    list: readonly OptionRow[],
    prefix: string,
    found: Map<string, unknown>,
    groups: Map<string, GroupSpec>,
    shared?: ReadonlyMap<string, BodyRow>,
  ): void => {
    for (const row of list) {
      if (row.kind === "use") {
        const target = shared?.get(row.id);
        if (target !== undefined)
          defaultsUnder(
            [
              prepared !== undefined
                ? prepared.applyUse(target, row)
                : applyUse(target, row),
            ],
            prefix,
            found,
            groups,
          );
      } else if (row.kind === "section" || row.kind === "row") {
        defaultsUnder(row.rows, prefix, found, groups, shared);
      } else if (row.kind === "input") {
        found.set(
          prefix + row.id,
          row.unavailable === undefined ? readWhenUnset(row) : undefined,
        );
      } else if (row.kind === "state") {
        found.set(prefix + row.id, row.default);
      } else if (row.kind === "choice") {
        const path = prefix + row.id;
        const key = chosen.has(path) ? chosen.get(path) : unsettledKey(path);
        if (prepared !== undefined) {
          const choice = prepared.getChoice(row);
          const selectedOption =
            key === undefined || key === null
              ? undefined
              : choice.optionsByKey.get(key);
          if (selectedOption !== undefined) {
            defaultsUnder(
              selectedOption.option.rows,
              `${path}.`,
              found,
              groups,
              choice.shared,
            );
          }
        } else {
          const option = row.options.find((item) => item.key === key);
          if (option !== undefined) {
            defaultsUnder(
              option.rows,
              `${path}.`,
              found,
              groups,
              new Map(
                row.shared
                  .filter((item) => item.kind !== "row")
                  .map((item) => [(item as { id: string }).id, item]),
              ),
            );
          }
        }
      } else if (row.kind === "typeChoice") {
        const path = prefix + row.id;
        const selectedKey = stateOf(path)?.selected;
        if (prepared !== undefined) {
          const variantExists =
            selectedKey !== undefined &&
            row.variants?.some((item) => item.key === selectedKey) === true;
          defaultsUnder(
            prepared.getTypeChoiceRows(
              row,
              variantExists ? selectedKey : undefined,
              true,
            ),
            `${path}.`,
            found,
            groups,
          );
        } else {
          const variant = row.variants?.find(
            (item) => item.key === selectedKey,
          );
          defaultsUnder(
            [...row.rows, ...(variant?.rows ?? [])],
            `${path}.`,
            found,
            groups,
          );
        }
      } else if (row.kind === "group") {
        const path = prefix + row.id;
        groups.set(path, row);
        for (const key of membersFor(path)) {
          if (row.value !== undefined)
            found.set(
              `${path}.${key}`,
              row.value.kind === "input" && row.value.unavailable === undefined
                ? readWhenUnset(row.value)
                : undefined,
            );
          else
            defaultsUnder(row.member ?? [], `${path}.${key}.`, found, groups);
        }
      }
    }
  };

  /**
   * The flattened id of each name a formula in this scope can write, the names
   * under options not chosen, and the names a forwarded construct fixes to a
   * definition's value instead of a row.
   */
  const scopeNames =
    prepared !== undefined
      ? prepared.scopeNamesCache
      : new WeakMap<readonly OptionRow[], ReturnType<typeof framesNamesOf>>();
  const namesAt = (
    scope: Scope,
  ): {
    readonly where: Map<string, string>;
    readonly unknown: Set<string>;
    readonly fixed: Map<string, Exclude<OuterName, { row: string }>>;
  } => {
    const where = new Map<string, string>();
    const unknown = new Set<string>();
    const fixed = new Map<string, Exclude<OuterName, { row: string }>>();
    for (const frame of scope.formulaFrames) {
      if (frame.outer !== undefined) {
        // A name outside a forwarded construct: a row of this node, or the
        // definition's fixed value, or unknown when the inner scope cannot say.
        for (const name of (prepared !== undefined
          ? prepared.getScopeNames(frame.rows)
          : framesNamesOf([frame.rows], scopeNames)
        ).names.keys()) {
          const meaning = frame.outer[name];
          fixed.delete(name);
          if (meaning === undefined) unknown.add(name);
          else if ("row" in meaning) {
            where.set(name, meaning.row);
            unknown.delete(name);
          } else {
            fixed.set(name, meaning);
            unknown.delete(name);
          }
        }
        continue;
      }
      const hidden = unchosen(frame.rows, frame.prefix);
      for (const name of frame.hidden ?? []) hidden.add(name);
      for (const name of (prepared !== undefined
        ? prepared.getScopeNames(frame.rows)
        : framesNamesOf([frame.rows], scopeNames)
      ).names.keys()) {
        where.set(name, frame.prefix + name);
        fixed.delete(name);
        if (hidden.has(name)) unknown.add(name);
        else unknown.delete(name);
      }
    }
    return { where, unknown, fixed };
  };

  const sourceNodes = new WeakMap<
    OuterSource,
    { readonly node: NodeData; readonly connectivity: Connectivity }
  >();
  const sourceValues = new WeakMap<
    OuterSource,
    ElaboratedInterface["formulaValues"]
  >();
  const sourceNode = (
    source: OuterSource,
  ): { readonly node: NodeData; readonly connectivity: Connectivity } => {
    const cached = sourceNodes.get(source);
    if (cached !== undefined) return cached;
    const parent =
      source.parent === undefined
        ? { node, connectivity }
        : sourceNode(source.parent);
    const resolve = (inner: NodeData): NodeSchema | undefined =>
      Object.hasOwn(source.schemas, inner.id)
        ? source.schemas[inner.id]
        : undefined;
    const projection = projectConstructs(source.graph, parent.node, resolve);
    const inner = buildGraphConnectivity(source.graph)(source.node.id);
    const connected = (port: string, side: "inputs" | "outputs"): boolean => {
      const query =
        side === "inputs"
          ? parent.connectivity.isInputConnected
          : parent.connectivity.isOutputConnected;
      for (const item of boundaryItems(source.graph.boundary, side) ?? []) {
        for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
          if (!("node" in binding) || binding.node !== source.node.id) continue;
          const outer =
            binding.kind === "construct"
              ? outerConstructAddress(
                  source.graph,
                  binding,
                  item.id,
                  port,
                  resolve,
                )
              : binding.kind === "port" && binding.port === port
                ? item.id
                : undefined;
          if (outer !== undefined && query(outer)) return true;
        }
      }
      return false;
    };
    const projected = {
      node: {
        ...source.node,
        values: projection.values.get(source.node.id) ?? source.node.values,
        ...(projection.dynamic.get(source.node.id) !== undefined
          ? { dynamic: projection.dynamic.get(source.node.id)! }
          : {}),
      },
      connectivity: {
        isWidgetTapConnected: (port: string) =>
          inner.isWidgetTapConnected?.(port) ?? false,
        isInputConnected: (port: string) =>
          inner.isInputConnected(port) || connected(port, "inputs"),
        isOutputConnected: (port: string, kind?: "port" | "tap") =>
          inner.isOutputConnected(port, kind) ||
          (kind !== "tap" && connected(port, "outputs")),
      },
    };
    sourceNodes.set(source, projected);
    return projected;
  };
  const fixedValue = (
    meaning: Exclude<OuterName, { row: string }>,
  ): ElaboratedFormulaValue | undefined => {
    if ("value" in meaning) return meaning;
    let values = sourceValues.get(meaning.source);
    if (values === undefined) {
      const projected = sourceNode(meaning.source);
      values = elaborateInterface(
        meaning.source.schemas[meaning.source.node.id]!,
        projected.node,
        projected.connectivity,
        {
          promoteGhosts: false,
          ...(options.lookupAnswers !== undefined
            ? { lookupAnswers: options.lookupAnswers }
            : {}),
        },
      ).formulaValues;
      sourceValues.set(meaning.source, values);
    }
    const value = Object.hasOwn(values, meaning.path)
      ? values[meaning.path]
      : undefined;
    return value === undefined
      ? undefined
      : {
          ...value,
          lookups: (value.lookups ?? []).map((site) => ({
            ...site,
            call: {
              ...site.call,
              nodeType: site.call.nodeType ?? meaning.source.node.type,
            },
          })),
        };
  };
  const readFixedValue = (
    meaning: Exclude<OuterName, { row: string }>,
  ): ElaboratedFormulaValue | undefined => {
    const value = fixedValue(meaning);
    useLookups(value?.lookups ?? []);
    if (value?.pending === true) readWaiting = true;
    return value;
  };

  const partsAt = (
    widget: WidgetSpec,
    scope: Scope,
  ): WidgetParts | undefined => {
    if (widget.writes === undefined && widget.reads === undefined)
      return undefined;
    const { where, unknown, fixed } = namesAt(scope);
    const resolve = (
      mapping: Readonly<Record<string, string>> | undefined,
    ): Record<string, string> =>
      Object.fromEntries(
        Object.entries(mapping ?? {}).flatMap(([part, name]) => {
          const path = where.get(name);
          return path === undefined || unknown.has(name) || fixed.has(name)
            ? []
            : [[part, path]];
        }),
      );
    return { writes: resolve(widget.writes), reads: resolve(widget.reads) };
  };

  type ResolvedFormulaScope = FormulaScope & {
    readonly inputs: ReadonlySet<string>;
    readonly assets: ReadonlySet<string>;
    readonly typeChoices: ReadonlySet<string>;
  };

  const formulaScopeOf = (scope: Scope): ResolvedFormulaScope => {
    const inMember = scope.formulaFrames.some(
      (frame) => frame.index !== undefined,
    );
    if (prepared !== undefined) {
      const info = prepared.getScopeNode(scope.formulaFrames).ensure();
      return (
        inMember ? info.scopeTrue : info.scopeFalse
      ) as ResolvedFormulaScope;
    }
    const names = framesNamesOf(
      scope.formulaFrames.map((frame) => frame.rows),
      scopeNames,
    );
    return {
      names: names.names,
      inputs: names.inputs,
      assets: names.assets,
      typeChoices: names.typeChoices,
      tables,
      derived,
      inMember,
    };
  };

  /** Actions copy group maps; other consumers resolve inherited groups only when a formula reads them. */
  const contextOf = (
    scope: Scope,
    eagerGroups = false,
    required?: {
      readonly scope: ResolvedFormulaScope;
      readonly names: ReadonlySet<string>;
      readonly scopeNode?: PreparedScopeNode | undefined;
    },
  ): FormulaContext => {
    const scopeNode =
      required?.scopeNode ??
      (prepared !== undefined
        ? prepared.getScopeNode(scope.formulaFrames)
        : undefined);
    const scopeInfo = scopeNode?.ensure();
    const names = required?.scope ?? formulaScopeOf(scope);
    const { where, unknown, fixed } = namesAt(scope);
    let baseDefaults: Map<string, unknown>;
    let groups: Map<string, GroupSpec>;
    if (prepared !== undefined) {
      if (cachedDefaultsRevision !== chosenRevision) {
        cachedDefaults = new Map<string, unknown>();
        cachedGroups = new Map<string, GroupSpec>();
        defaultsUnder(schema.body, "", cachedDefaults, cachedGroups);
        cachedDefaultsRevision = chosenRevision;
      }
      baseDefaults = cachedDefaults;
      groups = cachedGroups;
    } else {
      baseDefaults = new Map<string, unknown>();
      groups = new Map<string, GroupSpec>();
      defaultsUnder(schema.body, "", baseDefaults, groups);
    }
    let defaults: ReadonlyMap<string, unknown> = baseDefaults;
    let mutableDefaults: Map<string, unknown> | undefined;
    for (const frame of scope.formulaFrames) {
      // A member the node shows but does not store reads its own rows' defaults.
      for (const row of getScopeRows(frame.rows)) {
        if (row.kind !== "input" && row.kind !== "state") continue;
        const path = frame.prefix + row.id;
        if (!defaults.has(path)) {
          if (mutableDefaults === undefined)
            defaults = mutableDefaults = new Map(baseDefaults);
          mutableDefaults.set(
            path,
            row.kind === "input"
              ? row.unavailable === undefined
                ? readWhenUnset(row)
                : undefined
              : row.default,
          );
        }
      }
    }
    let member: FormulaFrame | undefined;
    for (let index = scope.formulaFrames.length - 1; index >= 0; index--) {
      if (scope.formulaFrames[index]!.index !== undefined) {
        member = scope.formulaFrames[index];
        break;
      }
    }
    const valueOf = (name: string) => {
      if (unknown.has(name)) return undefined;
      const reference = fixed.get(name);
      const constant =
        reference === undefined ? undefined : readFixedValue(reference);
      const path = where.get(name);
      const value =
        constant !== undefined
          ? constant.linked === true
            ? undefined
            : constant.value
          : path === undefined
            ? undefined
            : linked(path)
              ? options.incomingValue?.(path)
              : Object.hasOwn(node.values, path)
                ? node.values[path]
                : defaults.get(path);
      return value;
    };
    const readAssetFact = (
      name: string,
      fact: AssetFactItem,
    ): FormulaValue | undefined => {
      const value = valueOf(name);
      const path = where.get(name);
      const reference = fixed.get(name);
      if (unknown.has(name)) return undefined;
      const held =
        path === undefined || reference !== undefined
          ? undefined
          : options.inputFacts?.(path);
      if (
        path !== undefined &&
        reference === undefined &&
        !linked(path) &&
        value == null &&
        held === undefined
      )
        readEmpty = path;
      if (fact === "sizes") return held?.sizes;
      if (fact === "clip_count")
        return held?.clipCount !== undefined &&
          Number.isSafeInteger(held.clipCount) &&
          held.clipCount >= 0
          ? BigInt(held.clipCount)
          : undefined;
      if (fact === "frame_sizes")
        return held?.frameSizes?.every(
          (size) => Number.isSafeInteger(size) && size >= 0,
        )
          ? held.frameSizes.map((size) => BigInt(size))
          : undefined;
      if (fact === "kind" && held?.kind !== undefined) return held.kind;
      if (fact !== "filename" && fact !== "kind") {
        const numeric = (held ??
          (isAssetRefValue(value)
            ? options.fileFacts?.(value.digest)
            : undefined))?.[fact];
        if (numeric === undefined && held?.pending?.includes(fact))
          readFactPending = true;
        else if (numeric === undefined || !Number.isFinite(numeric))
          readFactUnavailable = true;
        if (numeric === undefined || !Number.isFinite(numeric))
          return undefined;
        return fact === "width" || fact === "height" || fact === "frames"
          ? Number.isSafeInteger(numeric)
            ? BigInt(numeric)
            : undefined
          : numeric;
      }
      if (!isAssetRefValue(value)) return undefined;
      if (fact === "filename") return value.name.split(/[\\/]/).at(-1);
      if (value.mediaType === "") return undefined;
      const kind = /^(image|video|audio|model|text)\//.exec(
        value.mediaType,
      )?.[1];
      return kind === "model" ? "3d" : (kind ?? "file");
    };
    const registerGroupFacts = (
      factsMap: LazyValues<FormulaValue>,
      sizesMap: LazyValues<number>,
      keysMap: LazyValues<readonly string[]>,
      name: string,
      path: string,
    ): void => {
      const members = membersFor(path);
      sizesMap.set(name, members.length);
      keysMap.set(name, members);
      for (const fact of ["sizes", "kind"] as const)
        factsMap.setLazy(`${fact}(${name})`, () => {
          const group = groups.get(path);
          if (group?.value?.kind !== "input") return undefined;
          const ordered: string[] = [];
          let mediaKind: string | undefined;
          for (const [index, key] of members.entries()) {
            const memberPath = `${path}.${key}`;
            const optional =
              group.value.optional ||
              (group.optionalAfterMinimum && index >= group.minMembers);
            if (
              optional &&
              !linked(memberPath) &&
              (node.values[memberPath] ?? defaults.get(memberPath)) == null
            )
              continue;
            const held = options.inputFacts?.(memberPath);
            if (held?.kind === undefined || held.sizes === undefined)
              return undefined;
            if (mediaKind !== undefined && mediaKind !== held.kind)
              return undefined;
            mediaKind = held.kind;
            ordered.push(...held.sizes);
          }
          return fact === "sizes" ? ordered : mediaKind;
        });
    };

    if (scopeInfo !== undefined && required === undefined && fixed.size === 0) {
      const values = new LazyValues(undefined, undefined, {
        list: scopeInfo.valueNames,
        names: scopeInfo.valueSet,
        read: (name) => {
          if (unknown.has(name)) return UNKNOWN;
          const kind = names.names.get(name)!;
          const path = where.get(name)!;
          if (kind.endsWith("[]")) {
            const dot = path.lastIndexOf(".");
            const group = path.slice(0, dot);
            const row = path.slice(dot + 1);
            const list: (bigint | number | boolean | string | null)[] = [];
            for (const key of membersFor(group)) {
              const value = valueFor(
                `${group}.${key}.${row}`,
                kind.slice(0, -2) as FormulaNameKind,
                defaults.get(`${group}.${key}.${row}`),
              );
              if (value === UNKNOWN || Array.isArray(value)) return UNKNOWN;
              list.push(value as bigint | number | boolean | string | null);
            }
            return list;
          }
          return valueFor(path, kind, defaults.get(path));
        },
      });
      const wired = new LazyValues<boolean>();
      const linkedTypes = new LazyValues<string | null>();
      for (const name of names.inputs) {
        if (unknown.has(name)) {
          wired.set(name, false);
        } else if (!names.names.get(name)?.endsWith("[]")) {
          const path = where.get(name)!;
          const isWired = linked(path);
          wired.set(name, isWired);
          if (isWired)
            linkedTypes.setLazy(
              name,
              () => options.incomingType?.(path) ?? null,
            );
        }
      }
      const facts = new LazyValues<FormulaValue>(undefined, undefined, {
        list: scopeInfo.baseFactNames,
        names: scopeInfo.baseFactSet,
        read: (key) => {
          const spec = scopeInfo.baseFactMap.get(key);
          if (spec === undefined) return undefined;
          const target = spec.target;
          if (spec.fact === "linked_list") {
            const path = where.get(target);
            if (unknown.has(target)) return false;
            if (path === undefined) return undefined;
            if (!linked(path)) return false;
            const cardinality = options.incomingCardinality?.(path);
            return cardinality === undefined || cardinality === "unknown"
              ? undefined
              : cardinality === "list";
          }
          if (spec.fact === "selected_variant") {
            const path = where.get(target);
            return path === undefined
              ? undefined
              : selectedVariant(path, scope);
          }
          if (spec.fact === "list_count") {
            const path = where.get(target);
            if (path === undefined || unknown.has(target)) return undefined;
            const count = options.listCountOf?.(path);
            return count === undefined ? undefined : BigInt(count);
          }
          return readAssetFact(target, spec.fact);
        },
      });
      const sizes = new LazyValues<number>();
      const keys = new LazyValues<readonly string[]>();
      for (const name of scopeInfo.groupNames) {
        if (!unknown.has(name))
          registerGroupFacts(facts, sizes, keys, name, where.get(name)!);
      }
      const fixedValues = new LazyValues<{
        readonly value: unknown;
        readonly linked?: true;
      }>();
      const fileFactDigests = new LazyValues<string>(undefined, undefined, {
        list: scopeInfo.fileDigestNames,
        names: scopeInfo.fileDigestSet,
        read: (name) => {
          const value = valueOf(name);
          return isAssetRefValue(value) ? value.digest : undefined;
        },
      });
      return {
        scope: names,
        values: {
          values,
          linked: wired,
          linkedTypes,
          facts,
          groupSizes: sizes,
          groupKeys: keys,
          memberIndex: member?.index ?? null,
          memberKey: member?.key ?? null,
        },
        fixed: fixedValues,
        unknown,
        fileFactDigests,
        paths: where,
        ...(scope.ghost ? { ghost: true as const } : {}),
      };
    }

    const values = new LazyValues();
    const wired = new LazyValues<boolean>();
    const linkedTypes = new LazyValues<string | null>();
    const facts = new LazyValues<FormulaValue>();
    const sizes = new LazyValues<number>();
    const keys = new LazyValues<readonly string[]>();
    const fixedValues = new LazyValues<{
      readonly value: unknown;
      readonly linked?: true;
    }>();
    const fileFactDigests = new LazyValues<string>();

    if (scopeInfo !== undefined && required !== undefined) {
      for (const name of required.names) {
        if (names.inputs.has(name)) {
          facts.setLazy(`linked_list(${name})`, () => {
            const path = where.get(name);
            if (unknown.has(name)) return false;
            const reference = fixed.get(name);
            if (reference !== undefined) {
              if (fixedValue(reference)?.linked !== true) return false;
              const cardinality =
                "source" in reference
                  ? options.incomingCardinality?.(
                      reference.path,
                      reference.source,
                    )
                  : undefined;
              return cardinality === undefined || cardinality === "unknown"
                ? undefined
                : cardinality === "list";
            }
            if (path === undefined) return undefined;
            if (!linked(path)) return false;
            const cardinality = options.incomingCardinality?.(path);
            return cardinality === undefined || cardinality === "unknown"
              ? undefined
              : cardinality === "list";
          });
          facts.setLazy(`list_count(${name})`, () => {
            const path = where.get(name);
            if (path === undefined || unknown.has(name) || fixed.has(name))
              return undefined;
            const count = options.listCountOf?.(path);
            return count === undefined ? undefined : BigInt(count);
          });
        }
        if (names.typeChoices.has(name)) {
          facts.setLazy(`selected_variant(${name})`, () => {
            const path = where.get(name);
            return path === undefined || fixed.has(name)
              ? undefined
              : selectedVariant(path, scope);
          });
        }
        const reference = fixed.get(name);
        if (reference !== undefined) {
          fixedValues.setLazy(name, () => {
            const constant = readFixedValue(reference);
            return constant === undefined
              ? undefined
              : {
                  value: constant.value,
                  ...(constant.linked === true
                    ? { linked: true as const }
                    : {}),
                };
          });
        }
        if (scopeInfo.fileDigestSet.has(name)) {
          fileFactDigests.setLazy(name, () => {
            const value = valueOf(name);
            return isAssetRefValue(value) ? value.digest : undefined;
          });
          for (const fact of ASSET_FACT_LIST)
            facts.setLazy(`${fact}(${name})`, () => readAssetFact(name, fact));
        }
        const kind = names.names.get(name);
        if (kind === undefined) continue;
        const path = where.get(name)!;
        if (reference !== undefined) {
          if (kind === "group") {
            if (eagerGroups) {
              const members = readFixedValue(reference)?.groupKeys;
              if (members !== undefined) {
                sizes.set(name, members.length);
                keys.set(name, members);
              }
            } else {
              sizes.setLazy(
                name,
                () => readFixedValue(reference)?.groupKeys?.length,
              );
              keys.setLazy(name, () => readFixedValue(reference)?.groupKeys);
            }
          }
          if (kind !== "opaque" && kind !== "group" && !kind.endsWith("[]"))
            values.setLazy(name, () => {
              const constant = readFixedValue(reference);
              return constant === undefined ||
                constant.unknown === true ||
                constant.linked === true ||
                constant.pending === true
                ? UNKNOWN
                : formulaValueOf(constant.value, kind);
            });
          if (names.inputs.has(name))
            wired.setLazy(name, () => fixedValue(reference)?.linked === true);
        } else if (unknown.has(name)) {
          if (kind !== "opaque" && kind !== "group")
            values.setLazy(name, () => UNKNOWN);
          if (names.inputs.has(name)) wired.set(name, false);
        } else if (kind === "group") {
          registerGroupFacts(facts, sizes, keys, name, path);
        } else if (kind.endsWith("[]")) {
          const dot = path.lastIndexOf(".");
          const group = path.slice(0, dot);
          const row = path.slice(dot + 1);
          values.setLazy(name, () => {
            const list: (bigint | number | boolean | string | null)[] = [];
            for (const key of membersFor(group)) {
              const value = valueFor(
                `${group}.${key}.${row}`,
                kind.slice(0, -2) as FormulaNameKind,
                defaults.get(`${group}.${key}.${row}`),
              );
              if (value === UNKNOWN || Array.isArray(value)) return UNKNOWN;
              list.push(value as bigint | number | boolean | string | null);
            }
            return list;
          });
        } else {
          if (kind !== "opaque")
            values.setLazy(name, () =>
              valueFor(path, kind, defaults.get(path)),
            );
          if (names.inputs.has(name)) wired.set(name, linked(path));
          if (names.inputs.has(name) && linked(path))
            linkedTypes.setLazy(
              name,
              () => options.incomingType?.(path) ?? null,
            );
        }
      }
      return {
        scope: names,
        values: {
          values,
          linked: wired,
          linkedTypes,
          facts,
          groupSizes: sizes,
          groupKeys: keys,
          memberIndex: member?.index ?? null,
          memberKey: member?.key ?? null,
        },
        fixed: fixedValues,
        unknown,
        fileFactDigests,
        paths: where,
        ...(scope.ghost ? { ghost: true as const } : {}),
      };
    }

    const needed = (name: string): boolean =>
      required === undefined || required.names.has(name);
    for (const name of names.inputs)
      if (needed(name))
        facts.setLazy(`linked_list(${name})`, () => {
          const path = where.get(name);
          if (unknown.has(name)) return false;
          const reference = fixed.get(name);
          if (reference !== undefined) {
            if (fixedValue(reference)?.linked !== true) return false;
            const cardinality =
              "source" in reference
                ? options.incomingCardinality?.(
                    reference.path,
                    reference.source,
                  )
                : undefined;
            return cardinality === undefined || cardinality === "unknown"
              ? undefined
              : cardinality === "list";
          }
          if (path === undefined) return undefined;
          if (!linked(path)) return false;
          const cardinality = options.incomingCardinality?.(path);
          return cardinality === undefined || cardinality === "unknown"
            ? undefined
            : cardinality === "list";
        });
    for (const name of names.typeChoices)
      if (needed(name))
        facts.setLazy(`selected_variant(${name})`, () => {
          const path = where.get(name);
          return path === undefined || fixed.has(name)
            ? undefined
            : selectedVariant(path, scope);
        });
    for (const [name, reference] of fixed)
      if (needed(name))
        fixedValues.setLazy(name, () => {
          const constant = readFixedValue(reference);
          return constant === undefined
            ? undefined
            : {
                value: constant.value,
                ...(constant.linked === true ? { linked: true as const } : {}),
              };
        });
    for (const name of names.inputs)
      if (needed(name))
        facts.setLazy(`list_count(${name})`, () => {
          const path = where.get(name);
          if (path === undefined || unknown.has(name) || fixed.has(name))
            return undefined;
          const count = options.listCountOf?.(path);
          return count === undefined ? undefined : BigInt(count);
        });
    const assetOrInputs =
      scopeInfo !== undefined
        ? scopeInfo.fileDigestNames
        : new Set([...names.assets, ...names.inputs]);
    for (const name of assetOrInputs)
      if (needed(name))
        fileFactDigests.setLazy(name, () => {
          const value = valueOf(name);
          return isAssetRefValue(value) ? value.digest : undefined;
        });
    for (const name of assetOrInputs)
      if (needed(name))
        for (const fact of ASSET_FACT_LIST)
          facts.setLazy(`${fact}(${name})`, () => readAssetFact(name, fact));
    for (const [name, kind] of names.names) {
      if (!needed(name)) continue;
      const path = where.get(name)!;
      const reference = fixed.get(name);
      if (reference !== undefined) {
        if (kind === "group") {
          if (eagerGroups) {
            const members = readFixedValue(reference)?.groupKeys;
            if (members !== undefined) {
              sizes.set(name, members.length);
              keys.set(name, members);
            }
          } else {
            sizes.setLazy(
              name,
              () => readFixedValue(reference)?.groupKeys?.length,
            );
            keys.setLazy(name, () => readFixedValue(reference)?.groupKeys);
          }
        }
        if (kind !== "opaque" && kind !== "group" && !kind.endsWith("[]"))
          values.setLazy(name, () => {
            const constant = readFixedValue(reference);
            return constant === undefined ||
              constant.unknown === true ||
              constant.linked === true ||
              constant.pending === true
              ? UNKNOWN
              : formulaValueOf(constant.value, kind);
          });
        if (names.inputs.has(name))
          wired.setLazy(name, () => fixedValue(reference)?.linked === true);
      } else if (unknown.has(name)) {
        // A group's size with no entry in `sizes` reads unknown.
        if (kind !== "opaque" && kind !== "group")
          values.setLazy(name, () => UNKNOWN);
        if (names.inputs.has(name)) wired.set(name, false);
      } else if (kind === "group") {
        registerGroupFacts(facts, sizes, keys, name, path);
      } else if (kind.endsWith("[]")) {
        const dot = path.lastIndexOf(".");
        const group = path.slice(0, dot);
        const row = path.slice(dot + 1);
        values.setLazy(name, () => {
          const list: (bigint | number | boolean | string | null)[] = [];
          for (const key of membersFor(group)) {
            const value = valueFor(
              `${group}.${key}.${row}`,
              kind.slice(0, -2) as FormulaNameKind,
              defaults.get(`${group}.${key}.${row}`),
            );
            if (value === UNKNOWN || Array.isArray(value)) return UNKNOWN;
            list.push(value as bigint | number | boolean | string | null);
          }
          return list;
        });
      } else {
        if (kind !== "opaque")
          values.setLazy(name, () => valueFor(path, kind, defaults.get(path)));
        if (names.inputs.has(name)) wired.set(name, linked(path));
        if (names.inputs.has(name) && linked(path))
          linkedTypes.setLazy(name, () => options.incomingType?.(path) ?? null);
      }
    }
    return {
      scope: names,
      values: {
        values,
        linked: wired,
        linkedTypes,
        facts,
        groupSizes: sizes,
        groupKeys: keys,
        memberIndex: member?.index ?? null,
        memberKey: member?.key ?? null,
      },
      fixed: fixedValues,
      unknown,
      fileFactDigests,
      paths: where,
      ...(scope.ghost ? { ghost: true as const } : {}),
    };
  };

  const evaluate = (
    text: string,
    scope: Scope,
    onRead?: (path: string) => void,
  ): ReturnType<Formula["evaluate"]> => {
    try {
      const inMember = scope.formulaFrames.some(
        (frame) => frame.index !== undefined,
      );
      const scopeNode =
        prepared !== undefined
          ? prepared.getScopeNode(scope.formulaFrames)
          : undefined;
      const formulaScope =
        scopeNode !== undefined
          ? ((inMember
              ? scopeNode.ensure().scopeTrue
              : scopeNode.ensure().scopeFalse) as ResolvedFormulaScope)
          : formulaScopeOf(scope);
      const formula =
        scopeNode !== undefined
          ? scopeNode.parse(text, inMember)
          : Formula.parse(text, formulaScope);
      const context = contextOf(scope, false, {
        scope: formulaScope,
        names: formula.uses().names,
        scopeNode,
      });
      return formula.evaluate(
        onRead === undefined
          ? context.values
          : {
              ...context.values,
              onRead: (name, fact) => {
                const path = context.paths.get(name);
                if (fact === undefined && path !== undefined) onRead(path);
              },
            },
      );
    } catch (error) {
      if (error instanceof FormulaRefused)
        return { kind: "failed", reason: error.message };
      throw error;
    }
  };

  /**
   * A lookup argument that names a file field, which a formula cannot read:
   * the picked file as the node stores it, the same value the run sends.
   * Null when no file is picked, unknown when a wire feeds the field or its
   * option is not chosen; `path` is the field's flattened id when it is a
   * row of this node. Undefined for a formula or any other name.
   */
  const fileArgument = (
    argument: LookupSpec["args"][number],
    scope: Scope,
  ): { readonly value: Json | Unknown; readonly path?: string } | undefined => {
    if (typeof argument !== "string") return undefined;
    const name = argument;
    const assets =
      prepared !== undefined
        ? prepared.getScopeNode(scope.formulaFrames).ensure().names.assets
        : framesNamesOf(
            scope.formulaFrames.map((frame) => frame.rows),
            scopeNames,
          ).assets;
    if (!assets.has(name)) return undefined;
    const { where, unknown, fixed } = namesAt(scope);
    const reference = fixed.get(name);
    if (reference !== undefined) {
      const constant = readFixedValue(reference);
      return {
        value:
          constant === undefined ||
          constant.unknown === true ||
          constant.linked === true ||
          constant.pending === true
            ? UNKNOWN
            : ((constant.value ?? null) as Json),
      };
    }
    const path = where.get(name);
    if (path === undefined || unknown.has(name) || linked(path))
      return { value: UNKNOWN, ...(path === undefined ? {} : { path }) };
    return {
      value:
        (Object.hasOwn(node.values, path) ? node.values[path] : null) ?? null,
      path,
    };
  };

  /**
   * A literal as itself; a formula's answer when it is of `type`. Undefined
   * when the formula is unknown or fails, so each caller gives the plan's
   * "while unknown" answer.
   */
  function answer(
    value: Formulated<string> | undefined,
    scope: Scope,
    type: "string",
  ): string | undefined;
  function answer(
    value: Formulated<boolean> | undefined,
    scope: Scope,
    type: "boolean",
  ): boolean | undefined;
  function answer(
    value: Formulated<string | boolean> | undefined,
    scope: Scope,
    type: "string" | "boolean",
  ): string | boolean | undefined {
    if (value === undefined || typeof value === type)
      return value as string | boolean | undefined;
    if (!isFormulaSpec(value)) return undefined;
    const outcome = evaluate(value.formula, scope);
    return outcome.kind === "value" && typeof outcome.value === type
      ? (outcome.value as string | boolean)
      : type === "string"
        ? value.fallback
        : undefined;
  }

  /** Explicit labels stay authored; raw names are lowercase words, not stored ids. */
  const labelOf = (
    value: Formulated<string> | undefined,
    id: string,
    scope: Scope,
  ): string => {
    const label = answer(value, scope, "string");
    return label === undefined || label === ""
      ? id.replaceAll("_", " ").toLowerCase()
      : label;
  };

  const headingOf = (
    value: Formulated<string> | undefined,
    id: string,
    scope: Scope,
  ): string => {
    const label = labelOf(value, id, scope);
    return label.charAt(0).toUpperCase() + label.slice(1);
  };

  /**
   * The input a formula that is not known waits for: the first name it reads
   * that is unknown or wired, by flattened id. Its text when none resolves.
   */
  const waitingFor = (text: string, scope: Scope): string => {
    const inMember = scope.formulaFrames.some(
      (frame) => frame.index !== undefined,
    );
    const { where, unknown } = namesAt(scope);
    let reads: readonly string[] = [];
    try {
      if (prepared !== undefined) {
        reads = [
          ...prepared
            .getScopeNode(scope.formulaFrames)
            .parse(text, inMember)
            .uses().names,
        ];
      } else {
        const names = framesNamesOf(
          scope.formulaFrames.map((frame) => frame.rows),
          scopeNames,
        );
        reads = [
          ...Formula.parse(text, {
            names: names.names,
            inputs: names.inputs,
            assets: names.assets,
            typeChoices: names.typeChoices,
            tables,
            derived,
            inMember,
          }).uses().names,
        ];
      }
    } catch (error) {
      if (!(error instanceof FormulaRefused)) throw error;
    }
    const paths = reads.flatMap((name) => {
      const path = where.get(name);
      return path === undefined
        ? []
        : [{ path, waits: unknown.has(name) || linked(path) }];
    });
    return (paths.find((item) => item.waits) ?? paths[0])?.path ?? text;
  };

  /**
   * What the editor holds for a declared lookup in this scope, and the answer
   * in use, if any. Arguments are worked out as formulas; one that is not
   * known means nothing is called.
   */
  const lookedOf = (
    lookup: LookupSpec,
    scope: Scope,
  ): { readonly state: LookedState; readonly answer?: Json } => {
    if (options.lookupAnswers === undefined) return { state: { state: "off" } };
    const args: Json[] = [];
    for (const argument of lookup.args) {
      // A file field waits for its file to be picked, or for its wire.
      const file = fileArgument(argument, scope);
      if (file !== undefined) {
        if (file.value === UNKNOWN || file.value === null)
          return {
            state: {
              state: "waiting",
              input: file.path ?? (argument as string),
            },
          };
        args.push(file.value);
        continue;
      }
      const text = typeof argument === "string" ? argument : argument.formula;
      const outcome = evaluate(text, scope);
      if (outcome.kind === "unknown")
        return { state: { state: "waiting", input: waitingFor(text, scope) } };
      // A lookup takes no None argument.
      if (outcome.kind === "failed" || outcome.value === null)
        return { state: { state: "unavailable", reason: "invalid-arguments" } };
      args.push(jsonOf(outcome.value));
    }
    const call: LookupCallSpec = {
      lookup: lookup.lookup,
      args,
      ...lookupOrigin(scope),
    };
    const held = options.lookupAnswers(call.lookup, call.args);
    if (held === undefined) return { state: { state: "loading", call } };
    switch (held.state) {
      case "loading":
        return held.answer === undefined
          ? { state: { state: "loading", call } }
          : {
              state: { state: "ready", call, refreshing: true },
              answer: held.answer,
            };
      case "ready":
        return { state: { state: "ready", call }, answer: held.answer };
      case "stale":
        return {
          state: { state: "stale", call, reason: held.reason },
          answer: held.answer,
        };
      case "unavailable":
        return { state: { state: "unavailable", call, reason: held.reason } };
      case "paused":
        return held.answer === undefined
          ? { state: { state: "paused", call, kept: false } }
          : {
              state: { state: "paused", call, kept: true },
              answer: held.answer,
            };
    }
  };

  /** A held answer that does not fit where it is used: no answer, for these arguments. */
  const wrongShape = (state: LookedState): LookedState =>
    "call" in state && state.call !== undefined
      ? { state: "unavailable", call: state.call, reason: "wrong-shape" }
      : state;

  /**
   * A widget with its fields declared as a formula or a lookup worked out:
   * each answer in use replaces the field, and a field with none has no
   * value (no limit, no options, no completions). Limits that contradict
   * each other are a wrong shape, never swapped. While a worked-out offset
   * is not known the field has no step grid.
   */
  const lookedWidget = (
    widget: WidgetSpec & { readonly looked: NonNullable<WidgetSpec["looked"]> },
    scope: Scope,
  ): {
    readonly widget: WidgetSpec;
    readonly states: Partial<Record<LookedWidgetField, LookedState>>;
    readonly numericConstraintsPending: boolean;
  } => {
    const states: Partial<Record<LookedWidgetField, LookedState>> = {};
    let numericConstraintsPending = false;
    const fields: Record<string, unknown> = { ...widget.options };
    let completions = widget.textCompletions;
    const worked = new Set<LookedNumberField>();
    for (const [field, declared] of Object.entries(widget.looked) as [
      LookedWidgetField,
      FormulaSpec | LookupSpec,
    ][]) {
      let found: Json | undefined;
      if (isLookupSpec(declared)) {
        const site = lookedOf(declared, scope);
        states[field] = site.state;
        found = site.answer;
      } else {
        const outcome = evaluate(declared.formula, scope);
        if (outcome.kind === "value") found = jsonOf(outcome.value);
      }
      const value =
        found === undefined
          ? undefined
          : lookedAnswerValue(widget, field, found);
      if (
        found !== undefined &&
        value === undefined &&
        states[field] !== undefined
      )
        states[field] = wrongShape(states[field]);
      if (value === undefined) {
        if (field !== "options" && field !== "completions" && field !== "unit")
          numericConstraintsPending = true;
        if (field === "offset") fields[OFFSET_UNKNOWN] = true;
        continue;
      }
      if (field === "options") {
        fields["options"] = value;
      } else if (field === "completions") {
        completions = {
          items: (value as unknown[]).map((item) => {
            const option = normalizeComboOption(item)!;
            return {
              value: String(option.value),
              label: option.label,
              insertText: String(option.value),
              detail: option.info ?? "",
              kind: "identifier" as const,
            };
          }),
        };
      } else {
        if (value === null) delete fields[field];
        else fields[field] = value;
        worked.add(field);
      }
    }
    const min = limitOf(fields["min"]);
    const max = limitOf(fields["max"]);
    if (min !== undefined && max !== undefined && min > max) {
      numericConstraintsPending = true;
      for (const field of ["min", "max"] as const) {
        if (!worked.has(field)) continue;
        delete fields[field];
        const state = states[field];
        if (state !== undefined) states[field] = wrongShape(state);
      }
    }
    return {
      widget: {
        ...widget,
        options: fields,
        ...(completions !== undefined ? { textCompletions: completions } : {}),
      },
      states,
      numericConstraintsPending,
    };
  };

  const connectedPorts = [
    ...(connectivity.inputPorts?.() ?? []),
    ...(connectivity.outputPorts?.() ?? []),
  ];

  /**
   * Walk rows that are no longer part of the node for the ones a wire on
   * their input or output keeps. The walk settles nothing and reports
   * nothing: what it reads is not the node's.
   */
  const keep = (walk: () => void, duringCompile = false): void => {
    if ((!view && !duringCompile) || census) return;
    const reported = diagnostics.length;
    const settledBefore = new Map(chosen);
    const constructsBefore = new Set(constructs);
    const unknownBefore = new Map(unknownChoices);
    walk();
    diagnostics.length = Math.min(diagnostics.length, reported);
    chosen.clear();
    for (const [path, key] of settledBefore) chosen.set(path, key);
    constructs.clear();
    for (const path of constructsBefore) constructs.add(path);
    unknownChoices.clear();
    for (const [path, entry] of unknownBefore) unknownChoices.set(path, entry);
  };
  const problemRows = [...(options.problemRows ?? [])];
  /** Whether a wire reaches a row, or any row a box holds. */
  /** Whether the row, or a row the box holds at any depth, has a wire or a problem. */
  const heldUnder = (row: BodyRow | UseSpec, prefix: string): boolean => {
    if (row.kind === "section" || row.kind === "row")
      return row.rows.some((inner) => heldUnder(inner, prefix));
    if (
      row.kind === "note" ||
      row.kind === "button" ||
      row.kind === "editor" ||
      row.kind === "state"
    )
      return false;
    const path = prefix + row.id;
    const under = (port: string): boolean =>
      port === path || port.startsWith(`${path}.`);
    return (
      linked(path) ||
      connectivity.isOutputConnected(path) ||
      connectedPorts.some(under) ||
      problemRows.some(under)
    );
  };

  // -- Emission ---------------------------------------------------------------

  const boxed = (scope: Scope): { readonly boxes?: readonly string[] } =>
    scope.boxes.length > 0 ? { boxes: scope.boxes } : {};

  const common = (
    scope: Scope,
  ): Pick<
    ElaboratedInput,
    "origin" | "ancestry" | "materialize" | "boxes" | "countConditions"
  > => ({
    origin: scope.origin,
    ...(scope.countConditions === undefined
      ? {}
      : { countConditions: scope.countConditions }),
    ...(scope.ancestry.length > 0 ? { ancestry: scope.ancestry } : {}),
    ...(scope.frames !== undefined ? { materialize: scope.frames } : {}),
    ...boxed(scope),
  });

  /**
   * Announce a box before the rows it holds, and drop the announcement again
   * when `fill` adds no row that is drawn: a box with nothing shown in it,
   * such as a group hidden by its `visible`, is not drawn.
   */
  const box = (
    announce: ElaboratedBox,
    fill: (boxes: readonly string[]) => Partial<ElaboratedBox> | void,
  ): void => {
    const at = items.length;
    if (!push(announce)) return;
    const patch = fill([...(announce.boxes ?? []), announce.id]);
    if (items[at] !== announce) return;
    const added = items.slice(at + 1);
    const drawn = added.some(
      (item) =>
        item.kind !== "box" &&
        !(
          (item.kind === "input" || item.kind === "output") &&
          item.spec.hidden === true
        ),
    );
    if (!drawn)
      items.splice(
        at,
        items.length - at,
        ...added.filter((item) => item.kind !== "box"),
      );
    else if (patch) items[at] = { ...announce, ...patch };
  };

  const hintedWidget = (widget: WidgetSpec, scope: Scope): WidgetSpec => {
    const auto =
      widget.autoValue === undefined
        ? undefined
        : evaluate(widget.autoValue.formula, scope);
    const autoValue = auto?.kind === "value" ? jsonOf(auto.value) : undefined;
    const hasAutoValue =
      typeof autoValue === "number" &&
      Number.isFinite(autoValue) &&
      autoValue > 0;
    const percent = isNumberWidget(widget) && widget.options["unit"] === "%";
    if (
      !percent &&
      !hasAutoValue &&
      widget.placeholder === undefined &&
      widget.chain === undefined &&
      widget.element === undefined &&
      widget.representations === undefined
    ) {
      return widget;
    }
    const minimum = limitOf(widget.options["min"]),
      maximum = limitOf(widget.options["max"]);
    const min = Math.min(100, Math.max(0, Number(minimum ?? 0)));
    const max = Math.max(min, Math.min(100, Number(maximum ?? 100)));
    return {
      ...widget,
      options: {
        ...widget.options,
        ...(percent
          ? {
              min,
              max,
              ...(Array.isArray(widget.options["special"])
                ? {
                    special: widget.options["special"].filter((item) => {
                      const value =
                        item !== null && typeof item === "object"
                          ? limitOf(item.value)
                          : undefined;
                      return (
                        value !== undefined && value >= min && value <= max
                      );
                    }),
                  }
                : {}),
            }
          : {}),
        // Empty suppresses the multiline view's ordinary label-as-hint default.
        ...(widget.placeholder === undefined
          ? {}
          : { placeholder: answer(widget.placeholder, scope, "string") ?? "" }),
        ...(typeof autoValue === "number" &&
        Number.isFinite(autoValue) &&
        autoValue > 0
          ? { autoValue }
          : {}),
      },
      ...(widget.chain === undefined
        ? {}
        : {
            chain: {
              ...widget.chain,
              members: widget.chain.members.map(
                (member) => `${scope.prefix}${member}`,
              ),
            },
          }),
      ...(widget.element === undefined
        ? {}
        : { element: hintedWidget(widget.element, scope) }),
      ...(widget.representations === undefined
        ? {}
        : {
            representations: {
              ...widget.representations,
              representations: widget.representations.representations.map(
                (item) => ({
                  ...item,
                  widget: hintedWidget(item.widget, scope),
                }),
              ),
            },
          }),
    };
  };

  const emitInput = (
    row: InputSpec,
    path: string,
    scope: Scope,
    label?: string,
    extra: Partial<ElaboratedInput> = {},
  ): void => {
    if (
      scope.kept !== undefined &&
      (!view ||
        emittedInputs.has(path) ||
        (!connectivity.isInputConnected(path) &&
          !connectivity.isWidgetTapConnected?.(path)))
    )
      return;
    if (!claim(emittedInputs, activeInputs, path, scope)) {
      exhaust(
        "elab.projectedNamespaceCollision",
        `projected input namespace collision at '${path}'`,
      );
      return;
    }
    const outerLookups = readingLookups;
    const dependencies = new Set<LookupSite>(readingLookups);
    readingLookups = dependencies;
    // A save target the node did not name reads as what it is, not as its stored input id.
    const own =
      row.labelFormula === undefined &&
      row.displayName === undefined &&
      canonicalTypeIdOf(row.type) === "SAVE_TARGET"
        ? t("saveTargetWidget.fieldName")
        : labelOf(row.labelFormula ?? row.displayName, row.id, scope);
    const boxedLabel =
      label === undefined &&
      scope.inMemberBox &&
      scope.labelPrefix !== undefined;
    let spec: InputSpec = {
      ...row,
      id: path,
      displayName:
        label ??
        (scope.labelPrefix !== undefined ? `${scope.labelPrefix} ${own}` : own),
      optional: row.optional || !scope.required || scope.ghost,
      ...(scope.section !== undefined ? { section: scope.section } : {}),
      ...(scope.hidden ? { hidden: true as const } : {}),
      ...(scope.typeMember !== undefined
        ? { type: scopeType(row.type, scope.typeMember) }
        : {}),
    };
    const widget = spec.widget;
    if (widget?.editableOptions) {
      const stored = stateOf(path)?.options;
      if (stored !== undefined)
        spec = {
          ...spec,
          widget: {
            ...widget,
            options: { ...widget.options, options: stored },
          },
        };
    }
    const declared = spec.widget;
    const lookupScope =
      row.lookupScope === undefined
        ? scope
        : { ...scope, formulaFrames: outerFrames(row.lookupScope) };
    const looked =
      declared?.looked === undefined
        ? undefined
        : lookedWidget({ ...declared, looked: declared.looked }, lookupScope);
    if (looked !== undefined) spec = { ...spec, widget: looked.widget };
    if (spec.widget !== undefined)
      spec = { ...spec, widget: hintedWidget(spec.widget, lookupScope) };
    const parts =
      row.widget === undefined ? undefined : partsAt(row.widget, scope);
    // A field that is not sent is drawn and edited but never reaches the run.
    const sent = !(
      scope.ghost ||
      scope.dormant ||
      row.sent === false ||
      row.unavailable !== undefined
    );
    const hiddenByScope = scope.hidden && row.hidden !== true;
    const readOnly = answer(row.readOnly, scope, "boolean") === true;
    const disabled = answer(row.disabled, scope, "boolean") === true;
    const disabledReason = disabled
      ? answer(row.disabledReason, scope, "string")
      : undefined;
    // A census also visits rows not chosen; they never replace a chosen row's entry.
    if (!scope.dormant || !unsetReads.has(path))
      unsetReads.set(
        path,
        readWhenUnset(
          sent ? sentSpecOf(spec, hiddenByScope) : { ...spec, sent: false },
        ),
      );
    if (!scope.ghost && !scope.dormant && scope.kept === undefined)
      formulaDefaults.set(path, unsetReads.get(path));
    readingLookups = outerLookups;
    useLookups(dependencies);
    push({
      kind: "input",
      address: { port: path },
      ...(sent ? { apiName: path } : {}),
      ...(scope.inactiveOption ? { inactiveOption: true as const } : {}),
      spec,
      ...common(scope),
      ...(readOnly ? { readOnly: true as const } : {}),
      ...(disabled ? { disabled: true as const } : {}),
      ...(disabledReason ? { disabledReason } : {}),
      ...(parts !== undefined ? { parts } : {}),
      ...(scope.kept !== undefined ? { kept: scope.kept } : {}),
      ...(row.unavailable !== undefined
        ? { kept: row.unavailable.message }
        : {}),
      ...(boxedLabel ? { ownLabel: own } : {}),
      ...(looked !== undefined && Object.keys(looked.states).length > 0
        ? { looked: looked.states }
        : {}),
      ...(dependencies.size ? { lookupDependencies: [...dependencies] } : {}),
      ...(looked?.numericConstraintsPending
        ? { numericConstraintsPending: true as const }
        : {}),
      ...(hiddenByScope ? { hiddenByScope: true as const } : {}),
      ...(scope.hiddenByDeclaration
        ? { hiddenByDeclaration: true as const }
        : {}),
      ...extra,
    });
    if (row.automatic !== undefined && !scope.dormant && !linked(path)) {
      // On a subgraph node it is worked out in the inner node's scope.
      const site = { row: spec, scope: lookupScope };
      if (Object.hasOwn(node.values, path)) fixedSites.set(path, site);
      else sites.set(path, site);
    }
  };

  const emitOutput = (
    row: OutputSpec,
    path: string,
    scope: Scope,
    label?: string,
  ): void => {
    if (row.typeFromFirst !== undefined) {
      const { typeFromFirst, ...resolved } = row;
      const first = stateOf(typeFromFirst)?.members?.[0];
      row =
        first === undefined
          ? resolved
          : {
              ...resolved,
              type: scopeType(row.type, `${typeFromFirst}.${first}`),
            };
    }
    if (
      scope.kept !== undefined &&
      (emittedOutputs.has(path) ||
        !connectivity.isOutputConnected(path, "port"))
    )
      return;
    if (!claim(emittedOutputs, activeOutputs, path, scope)) {
      exhaust(
        "elab.projectedNamespaceCollision",
        `projected output namespace collision at '${path}'`,
      );
      return;
    }
    const own = labelOf(row.labelFormula ?? row.displayName, row.id, scope);
    const mediaFacts: Partial<Record<FileFactName, number>> = {};
    const pending: FileFactName[] = [];
    for (const [name, formula] of Object.entries(row.mediaFacts ?? {})) {
      readFactUnavailable = false;
      readFactPending = false;
      const outcome = evaluate(formula.formula, scope);
      if (outcome.kind === "unknown" && !readFactUnavailable)
        pending.push(name as FileFactName);
      else {
        const value =
          outcome.kind === "value" &&
          (typeof outcome.value === "number" ||
            typeof outcome.value === "bigint")
            ? Number(outcome.value)
            : NaN;
        mediaFacts[name as FileFactName] =
          Number.isFinite(value) &&
          value > 0 &&
          (!["width", "height", "frames"].includes(name) ||
            Number.isSafeInteger(value))
            ? value
            : NaN;
      }
    }
    const boxedLabel =
      label === undefined &&
      scope.inMemberBox &&
      scope.labelPrefix !== undefined;
    // A conditional estimate holds only where its condition is known true.
    const { represents, ...unrepresented } = row;
    const { when, ...held } = represents ?? { input: "", rendition: "" };
    const sound =
      represents !== undefined &&
      (when === undefined || answer(when, scope, "boolean") === true);
    push({
      kind: "output",
      address: { port: path },
      spec: {
        ...unrepresented,
        ...(sound ? { represents: held } : {}),
        id: path,
        displayName:
          label ??
          (scope.labelPrefix !== undefined
            ? `${scope.labelPrefix} ${own}`
            : own),
        ...(scope.section !== undefined ? { section: scope.section } : {}),
        ...(scope.hidden ? { hidden: true as const } : {}),
        ...(scope.typeMember !== undefined
          ? { type: scopeType(row.type, scope.typeMember) }
          : {}),
      },
      ...common(scope),
      ...(scope.ghost || scope.dormant || row.unavailable !== undefined
        ? { wireable: false as const }
        : {}),
      ...(row.mirror !== undefined && !scope.mirrorUnavailable
        ? { mirrorContext: contextOf(scope) }
        : {}),
      ...(row.mediaFacts !== undefined && !scope.mirrorUnavailable
        ? { mediaFacts: { ...mediaFacts, pending } }
        : {}),
      ...(isFormulaSpec(row.listCount) && !scope.mirrorUnavailable
        ? { countContext: contextOf(scope) }
        : {}),
      ...(scope.kept !== undefined ? { kept: scope.kept } : {}),
      ...(row.unavailable !== undefined
        ? { kept: row.unavailable.message }
        : {}),
      ...(boxedLabel ? { ownLabel: own } : {}),
    });
  };

  // -- The walk ---------------------------------------------------------------

  const enter = (path: string): boolean => {
    if (halted) return false;
    if (depth + 1 > budget.maxDepth) {
      exhaust(
        "elab.budget.depth",
        `'${path}' nests deeper than ${budget.maxDepth}; elaboration stopped`,
      );
      return false;
    }
    depth++;
    return true;
  };

  const rows = (list: readonly OptionRow[], scope: Scope): void => {
    if (
      options.formulaContexts !== undefined &&
      !options.formulaContexts.has(scope.prefix)
    ) {
      options.formulaContexts.set(scope.prefix, contextOf(scope, true));
    }
    for (const raw of list) {
      if (halted) return;
      let row: BodyRow;
      if (raw.kind === "use") {
        const shared = scope.shared?.get(raw.id);
        if (shared === undefined) continue;
        if (prepared !== undefined) {
          row = prepared.applyUse(shared, raw as UseSpec);
        } else {
          row = applyUse(shared, raw as UseSpec);
          if (shared.kind === "choice" && row.kind === "choice")
            declaredKeys.set(
              row,
              shared.options.map((option) => option.key),
            );
        }
      } else {
        row = raw;
      }
      one(row, scope);
    }
  };

  /** The formula scope of a construct a subgraph node shows whole: its inner node's. */
  const outerFrames = (outer: OuterScope): readonly FormulaFrame[] =>
    prepared !== undefined
      ? prepared.getOuterFrames(outer)
      : outer.frames.map((frame) => ({
          prefix: "",
          rows: frame.rows,
          outer: frame.names,
          ...(outer.nodeType !== undefined ? { nodeType: outer.nodeType } : {}),
        }));

  /** Inside a construct a subgraph node shows whole, whose defaults are the definition's values. */
  const shownWhole = (scope: Scope): boolean =>
    scope.formulaFrames.some((frame) => frame.outer !== undefined);

  const one = (row: BodyRow, raw: Scope): void => {
    const outer = readingLookups;
    const dependencies = new Set<LookupSite>(outer);
    readingLookups = dependencies;
    try {
      rowBody(row, raw);
    } finally {
      readingLookups = outer;
      for (const site of dependencies) lookupDependencies.add(site);
      if (
        !raw.dormant &&
        raw.kept === undefined &&
        "id" in row &&
        dependencies.size > 0
      )
        rowLookupDependencies[raw.prefix + row.id] = [...dependencies];
    }
  };

  const rowBody = (row: BodyRow, raw: Scope): void => {
    if (
      options.inputPort !== undefined &&
      "id" in row &&
      row.kind !== "section" &&
      row.kind !== "note" &&
      row.kind !== "button"
    ) {
      const path = raw.prefix + row.id;
      if (
        options.inputPort !== path &&
        !options.inputPort.startsWith(`${path}.`)
      )
        return;
    }
    if (
      (row.kind === "input" || row.kind === "output") &&
      row.unavailable !== undefined
    ) {
      const path = raw.prefix + row.id;
      const unavailable = row.unavailable;
      const { code, message, inactive, construct } = unavailable;
      if (construct === true) {
        const wiredInputs = [
          ...new Set(
            (connectivity.inputPorts?.() ?? []).filter(
              (port) => port === path || port.startsWith(`${path}.`),
            ),
          ),
        ];
        const wiredOutputs = [
          ...new Set(
            (connectivity.outputPorts?.() ?? []).filter(
              (port) => port === path || port.startsWith(`${path}.`),
            ),
          ),
        ];
        const hasMemberWire =
          wiredInputs.some((port) => port !== path) ||
          wiredOutputs.some((port) => port !== path);
        if (hasMemberWire) {
          const storedMembers = stateOf(path)?.members ?? [];
          const memberLabels = stateOf(path)?.memberLabels;
          const entries: {
            readonly side: "input" | "output";
            readonly port: string;
          }[] = [
            ...wiredInputs.map((port) => ({ side: "input" as const, port })),
            ...wiredOutputs.map((port) => ({ side: "output" as const, port })),
          ].filter(
            (entry) =>
              options.inputPort === undefined ||
              entry.port === options.inputPort,
          );
          const zeroBasedPrefixes = new Set<string>();
          for (const { port } of entries) {
            if (!port.startsWith(`${path}.`)) continue;
            const key = port.slice(path.length + 1).split(".")[0]!;
            const match = /^([a-zA-Z_]+?)(\d+)$/.exec(key);
            if (match !== null && Number(match[2]) === 0)
              zeroBasedPrefixes.add(match[1]!);
          }
          const memberKeyOf = (port: string): string | undefined =>
            port.startsWith(`${path}.`)
              ? port.slice(path.length + 1).split(".")[0]
              : undefined;
          const keyOrder = (
            key: string | undefined,
          ): [number, number, string, number, string] => {
            if (key === undefined) return [0, -1, "", -1, ""];
            const storedIndex = storedMembers.indexOf(key);
            if (storedIndex >= 0) return [1, storedIndex, "", -1, key];
            const match = /^([a-zA-Z_]+?)(\d+)$/.exec(key);
            if (match !== null) return [2, 0, match[1]!, Number(match[2]), key];
            return [3, 0, key, 0, key];
          };
          entries.sort((a, b) => {
            const ka = keyOrder(memberKeyOf(a.port));
            const kb = keyOrder(memberKeyOf(b.port));
            for (let i = 0; i < ka.length; i++) {
              if (ka[i]! < kb[i]!) return -1;
              if (ka[i]! > kb[i]!) return 1;
            }
            if (a.port !== b.port) return a.port < b.port ? -1 : 1;
            return a.side === b.side ? 0 : a.side === "input" ? -1 : 1;
          });
          const labelFor = (port: string): string => {
            if (port === path) return labelOf(row.displayName, row.id, raw);
            const [memberKey, ...rest] = port.slice(path.length + 1).split(".");
            const custom = memberLabels?.[memberKey!];
            let head: string;
            if (custom !== undefined && custom !== "") {
              head = custom;
            } else {
              const storedIndex = storedMembers.indexOf(memberKey!);
              const match = /^([a-zA-Z_]+?)(\d+)$/.exec(memberKey!);
              if (match !== null) {
                const prefix = match[1]!;
                const num =
                  storedIndex >= 0
                    ? storedIndex + 1
                    : Number(match[2]) +
                      (zeroBasedPrefixes.has(prefix) ? 1 : 0);
                head = `${labelOf(undefined, prefix, raw)} ${num}`;
              } else {
                head = labelOf(undefined, memberKey!, raw);
              }
            }
            return rest.length === 0
              ? head
              : `${head} ${rest.map((seg) => labelOf(undefined, seg, raw)).join(" ")}`;
          };
          if (enter(path)) {
            try {
              const distinctMembers = new Set(
                entries
                  .map((entry) => memberKeyOf(entry.port))
                  .filter((key): key is string => key !== undefined),
              );
              box(
                {
                  kind: "box",
                  id: groupBoxKey(path),
                  box: "group",
                  construct: path,
                  label: headingOf(row.displayName, row.id, raw),
                  ...boxed(raw),
                },
                (boxes) => {
                  for (const [index, entry] of entries.entries()) {
                    const memberKey = memberKeyOf(entry.port);
                    const label = labelFor(entry.port);
                    problems.add(entry.port);
                    diagnostics.push(
                      diag("warning", "schema", code, message, {
                        refs: [{ portId: entry.port, direction: entry.side }],
                        ...(unavailable.source === undefined &&
                        unavailable.choice === undefined
                          ? {}
                          : {
                              data: {
                                ...(unavailable.source === undefined
                                  ? {}
                                  : { boundarySource: unavailable.source }),
                                ...(unavailable.choice === undefined
                                  ? {}
                                  : { boundaryChoice: unavailable.choice }),
                              },
                            }),
                      }),
                    );
                    const entryScope: Scope = {
                      ...raw,
                      boxes,
                      ...(memberKey === undefined
                        ? {}
                        : {
                            origin: {
                              kind: "member",
                              construct: path,
                              ordinal: index,
                              key: memberKey,
                            },
                            ancestry: [
                              ...raw.ancestry,
                              {
                                construct: path,
                                member: memberKey as DynamicMemberId,
                                ordinal: index,
                              },
                            ],
                          }),
                    };
                    if (entry.side === "input") {
                      emitInput(
                        {
                          kind: "input",
                          id: memberKey ?? row.id,
                          type: row.type,
                          optional: true,
                          sent: false,
                          unavailable,
                          displayName: label,
                        },
                        entry.port,
                        entryScope,
                        label,
                      );
                    } else {
                      emitOutput(
                        {
                          kind: "output",
                          id: memberKey ?? row.id,
                          type: row.type,
                          unavailable,
                          displayName: label,
                        },
                        entry.port,
                        entryScope,
                        label,
                      );
                    }
                  }
                  return distinctMembers.size > 0
                    ? { members: distinctMembers.size }
                    : undefined;
                },
              );
            } finally {
              depth--;
            }
          }
          return;
        }
      }
      if (
        inactive &&
        !census &&
        !connectivity.isInputConnected(path) &&
        !connectivity.isOutputConnected(path)
      ) {
        if (row.kind === "output" && code === "boundary.outputUnbound")
          emitOutput(row, path, raw);
        return;
      }
      problems.add(path);
      diagnostics.push(
        diag("warning", "schema", code, message, {
          refs: [{ portId: path, direction: row.kind }],
          ...(row.unavailable.source === undefined &&
          row.unavailable.choice === undefined
            ? {}
            : {
                data: {
                  ...(row.unavailable.source === undefined
                    ? {}
                    : { boundarySource: row.unavailable.source }),
                  ...(row.unavailable.choice === undefined
                    ? {}
                    : { boundaryChoice: row.unavailable.choice }),
                },
              }),
        }),
      );
      if (row.kind === "input") {
        // Inert rendering must not edit or evaluate the retained declaration.
        emitInput(
          {
            kind: "input",
            id: row.id,
            type: row.type,
            optional: true,
            sent: false,
            unavailable: row.unavailable,
            ...(row.displayName !== undefined
              ? { displayName: row.displayName }
              : {}),
          },
          path,
          raw,
        );
      } else emitOutput(row, path, raw);
      return;
    }
    const framed =
      "outer" in row && row.outer !== undefined
        ? { ...raw, formulaFrames: outerFrames(row.outer) }
        : raw;
    // A row hidden by its `visible` is still stored and sent to the run; a
    // row with a wire or a problem, or a box that holds one, shows anyway.
    const visible = "visible" in row ? row.visible : undefined;
    const hides =
      !framed.hidden &&
      ((visible !== undefined &&
        answer(visible, framed, "boolean") === false) ||
        ("visibleWhen" in row &&
          row.visibleWhen?.some(
            (condition) =>
              answer(
                { formula: condition.formula },
                { ...framed, formulaFrames: outerFrames(condition.scope) },
                "boolean",
              ) === false,
          )));
    if (hides) hid = true;
    const scope =
      hides && !heldUnder(row, framed.prefix)
        ? { ...framed, hidden: true }
        : framed;
    switch (row.kind) {
      case "preview":
        if (!scope.hidden && !scope.dormant)
          push({ kind: "preview", id: row.id });
        return;
      case "input":
        emitInput(row, scope.prefix + row.id, scope);
        return;
      case "output":
        emitOutput(row, scope.prefix + row.id, scope);
        return;
      case "state":
        statePaths.add(scope.prefix + row.id);
        if (!scope.ghost && !scope.dormant && scope.kept === undefined)
          formulaDefaults.set(scope.prefix + row.id, row.default);
        if (row.partOfRun) {
          emitInput(
            {
              kind: "input",
              id: row.id,
              type: row.type,
              optional: true,
              hidden: true,
              socketless: true,
              ...(row.default !== undefined
                ? { ext: { default: row.default } }
                : {}),
            },
            scope.prefix + row.id,
            scope,
          );
        }
        return;
      case "section":
        section(row, scope);
        return;
      case "row":
        line(row.rows, scope);
        return;
      case "group":
        group(row, scope.prefix + row.id, scope);
        return;
      case "choice":
        choice(row, scope.prefix + row.id, scope);
        return;
      case "typeChoice":
        typeChoice(row, scope.prefix + row.id, scope);
        return;
      case "described":
        described(row, scope.prefix + row.id, scope);
        return;
      case "editor":
        if ((!scope.dormant || census) && !scope.hidden) {
          push({
            kind: "editor",
            id: scope.prefix + row.id,
            ...(scope.dormant ? { inactiveOption: true as const } : {}),
            widget: row.widget,
            parts: partsAt(row.widget, scope) ?? { writes: {}, reads: {} },
            ...(row.visible !== undefined ? { visible: row.visible } : {}),
            ...(scope.section !== undefined ? { section: scope.section } : {}),
            ...common(scope),
          });
        }
        return;
      case "note":
      case "button":
        layoutRow(row, scope);
        return;
    }
  };

  /** A note or a button: drawn, never stored, compiled or wired. */
  const layoutRow = (
    row: NoteSpec | ButtonSpec,
    scope: Scope,
    adjacentTo?: string,
  ): string | undefined => {
    if (scope.ghost || scope.dormant || scope.hidden) return undefined;
    const id = scope.prefix + row.id;
    const placed = {
      ...(scope.section !== undefined ? { section: scope.section } : {}),
      ...boxed(scope),
      ...(adjacentTo !== undefined ? { adjacentTo } : {}),
    };
    let item: ElaboratedItem;
    if (row.kind === "note") {
      if (isLookupSpec(row.text)) {
        const site = lookedOf(row.text, scope);
        const text = typeof site.answer === "string" ? site.answer : undefined;
        const lookup =
          site.answer !== undefined && text === undefined
            ? wrongShape(site.state)
            : site.state;
        item =
          text !== undefined
            ? { kind: "note", id, text, lookup, ...placed }
            : {
                kind: "note",
                id,
                text: row.unknown ?? "",
                unknown: true,
                lookup,
                ...placed,
              };
      } else {
        const text = answer(row.text, scope, "string");
        item =
          text !== undefined
            ? { kind: "note", id, text, ...placed }
            : {
                kind: "note",
                id,
                text: row.unknown ?? "",
                unknown: true,
                ...placed,
              };
      }
    } else {
      // Unknown or failed: enabled, with no reason (section 2).
      const enabled = answer(row.enabled, scope, "boolean");
      const reason =
        enabled === false
          ? answer(row.disabledReason, scope, "string")
          : undefined;
      const tooltip = answer(row.tooltip, scope, "string");
      item = {
        kind: "button",
        id,
        label: labelOf(row.label, row.id, scope),
        spec: row,
        ...placed,
        ...(enabled === false ? { enabled: false as const } : {}),
        ...(reason ? { disabledReason: reason } : {}),
        ...(tooltip ? { tooltip } : {}),
      };
    }
    return push(item) ? lineKeyOf(item) : undefined;
  };

  const section = (row: SectionSpec, scope: Scope): void => {
    const id = scope.prefix + row.id;
    if (!enter(id)) return;
    if (scope.kept !== undefined) {
      // A kept row is drawn in the box around its choice or pin.
      rows(row.rows, scope);
      depth--;
      return;
    }
    const label = headingOf(row.displayName, row.id, scope);
    if (!scope.hidden)
      push({
        kind: "section",
        spec: {
          kind: "section",
          id,
          displayName: label,
          ...(row.collapsedByDefault ? { collapsedByDefault: true } : {}),
          ...(row.openName === false ? { openName: false as const } : {}),
        },
        ...(scope.section !== undefined ? { section: scope.section } : {}),
        ...boxed(scope),
      });
    rows(row.rows, { ...scope, section: id, boxes: [...scope.boxes, id] });
    depth--;
  };

  /** Fields side by side: each after the first is drawn beside the one before it. */
  const line = (list: readonly BodyRow[], scope: Scope): void => {
    if (!enter(`${scope.prefix}row`)) return;
    let previous: string | undefined;
    for (const row of list) {
      if (row.kind === "note" || row.kind === "button") {
        previous = layoutRow(row, scope, previous) ?? previous;
        continue;
      }
      if (row.kind !== "input") continue;
      const path = scope.prefix + row.id;
      one(
        previous === undefined || scope.kept !== undefined
          ? row
          : { ...row, adjacentTo: previous },
        scope,
      );
      const input = items.at(-1);
      if (
        input?.kind === "input" &&
        input.address.port === path &&
        input.spec.hidden !== true
      )
        previous = path;
    }
    depth--;
  };

  const memberLabelOf = (
    group: GroupSpec,
    path: string,
    key: string,
    position: number,
    scope: Scope,
  ): string => {
    const typed = stateOf(path)?.memberLabels?.[key];
    if (typed !== undefined && typed !== "") return typed;
    // A member's number counts this node's own members from 1; on a subgraph
    // node the members inside, which run first, are not counted.
    if (group.memberLabel !== undefined) {
      if (typeof group.memberLabel === "string") return group.memberLabel;
      const outcome = evaluate(group.memberLabel.formula, {
        ...scope,
        formulaFrames: [
          ...scope.formulaFrames,
          { prefix: `${path}.`, rows: [], index: position, key },
        ],
      });
      if (
        outcome.kind === "value" &&
        typeof outcome.value === "string" &&
        outcome.value !== ""
      )
        return outcome.value;
    }
    if (group.keys.kind === "named") return labelOf(undefined, key, scope);
    const number = String(position + 1);
    return group.keys.prefix === ""
      ? number
      : `${labelOf(undefined, group.keys.prefix, scope)} ${number}`;
  };

  const group = (row: GroupSpec, path: string, scope: Scope): void => {
    if (!enter(path)) return;
    if (!scope.ghost) constructs.add(path);
    groupPaths.add(path);
    try {
      box(
        {
          kind: "box",
          id: groupBoxKey(path),
          box: "group",
          construct: path,
          label: headingOf(row.displayName, row.id, scope),
          ...(row.grows === "button" ? { byHand: true as const } : {}),
          ...(row.maxMembers !== undefined
            ? { maxMembers: row.maxMembers }
            : {}),
          ...(row.reorderable === true && typeof row.grows === "string"
            ? { reorderable: true as const }
            : {}),
          ...(row.openName === false ? { openName: false as const } : {}),
          ...boxed(scope),
        },
        (boxes) => {
          const members = groupBody(row, path, { ...scope, boxes });
          return members === undefined ? undefined : { members };
        },
      );
    } finally {
      depth--;
    }
  };

  const countedMembers = (
    row: GroupSpec,
    scope: Scope,
    onRead?: (path: string) => void,
  ): { keys: string[]; available: boolean } => {
    const limit = memberLimitOf(row);
    const grows = row.grows;
    if (typeof grows !== "object" || !("count" in grows))
      return { keys: [], available: false };
    const outcome = evaluate(grows.count, scope, onRead);
    const value = outcome.kind === "value" ? outcome.value : undefined;
    const available =
      typeof value === "bigint" && value >= 0n && value <= BigInt(limit);
    const count = Math.min(
      typeof value === "bigint" && value >= 0n
        ? Number(value > BigInt(limit) ? BigInt(limit) : value)
        : row.minMembers,
      limit,
    );
    return {
      keys: Array.from(
        { length: count },
        (_, index) => memberKeyAt(row.keys, index)!,
      ),
      available,
    };
  };

  /** Emit a group's members; returns how many it shows, not counting the spare one. */
  const groupBody = (
    row: GroupSpec,
    path: string,
    scope: Scope,
  ): number | undefined => {
    const limit = memberLimitOf(row);
    const grows = row.grows;
    const countConditions =
      typeof grows === "object" && "count" in grows
        ? [
            ...(scope.countConditions ?? []),
            { formula: grows.count, context: contextOf(scope) },
          ]
        : scope.countConditions;
    if (countConditions !== undefined)
      countPathConditions[path] = countConditions;
    let keys: string[];
    let storedCount: number;
    let estimatedCount = false;
    let mirrorAvailable = !scope.mirrorUnavailable;
    if (typeof grows === "object" && "followList" in grows) {
      report(
        "elab.group.followList",
        `group '${path}' follows a list, and a field that holds a list of assets is not built yet`,
        path,
      );
      return undefined;
    }
    if (typeof grows === "object" && "count" in grows) {
      const counted = countedMembers(row, scope, (path) => {
        if (options.listCountValues?.[path] !== undefined)
          estimatedCount = true;
      });
      mirrorAvailable &&= counted.available;
      keys = counted.keys;
      storedCount = keys.length;
    } else {
      const state = stateOf(path);
      keys = [...(state?.members ?? [])];
      for (const key of keys) {
        if (keyPosition(row.keys, key) === undefined) {
          report(
            "elab.autogrow.badMember",
            `group '${path}' has a member key its naming rule cannot make: '${key}'`,
            path,
          );
          return;
        }
      }
      if (new Set(keys).size !== keys.length) {
        report(
          "elab.autogrow.badMember",
          `group '${path}' stores a member key twice`,
          path,
        );
        return;
      }
      if (keys.length > limit) {
        report(
          "elab.autogrow.overMax",
          `group '${path}' has more than ${limit} members`,
          path,
        );
        return;
      }
      storedCount = keys.length;
      if (
        !view &&
        !scope.ghost &&
        !scope.dormant &&
        storedCount < row.minMembers &&
        hasRequiredRow(row)
      ) {
        report(
          "elab.autogrow.underMin",
          `${path} needs at least ${row.minMembers} members; the run has ${storedCount}`,
          path,
        );
      }
    }
    if (membersVisited + keys.length > budget.maxMembers) {
      exhaust(
        "elab.budget.members",
        `group members exceed ${budget.maxMembers}; elaboration stopped`,
      );
      return;
    }
    if (
      mirrorAvailable &&
      !scope.ghost &&
      !scope.dormant &&
      scope.kept === undefined
    ) {
      mirrorMembers[path] = [...keys];
    }

    const holdsOutput =
      prepared !== undefined
        ? prepared.groupHoldsOutput(row)
        : memberRowsOf(row).some(function holds(item: OptionRow): boolean {
            switch (item.kind) {
              case "output":
                return true;
              case "section":
              case "row":
                return item.rows.some(holds);
              case "group":
                return memberRowsOf(item).some(holds);
              case "choice":
                return choiceScopeRows(item).some(holds);
              case "typeChoice":
                return [
                  ...item.rows,
                  ...(item.variants ?? []).flatMap((variant) => variant.rows),
                ].some(holds);
              case "described":
                return item.kinds.some((kind) => kind.kind === "output");
              default:
                return false;
            }
          });
    // The worker rechecks the interface without evaluating count formulas.
    // Record every active group's keys, including output-only counted members.
    const countedOutputs =
      typeof grows === "object" && "count" in grows && holdsOutput;
    if (!scope.ghost && !scope.dormant && (countedOutputs || storedCount > 0)) {
      outputMembers[path] = [...keys];
    }
    if (
      !scope.ghost &&
      !scope.dormant &&
      scope.kept === undefined &&
      typeof grows === "string"
    ) {
      formulaGroups.set(path, [...keys]);
    }

    let seq = Math.max(
      stateOf(path)?.seq ?? 0,
      ...keys.map((key) => keyPosition(row.keys, key)! + 1),
    );
    const offered: string[] = [];
    const fresh = (): string | undefined => {
      if (row.keys.kind === "named")
        return row.keys.names.find(
          (name) => !keys.includes(name) && !offered.includes(name),
        );
      if (seq >= Number.MAX_SAFE_INTEGER) return undefined;
      return memberKeyAt(row.keys, seq++);
    };
    const growthLabel =
      literalText(row.addLabel) ?? literalText(row.displayName) ?? row.id;
    const frameFor = (members: readonly string[]): MaterializeFrame => ({
      construct: path,
      members,
      ...(row.keys.kind === "numbered"
        ? { seq: keyPosition(row.keys, members.at(-1)!)! + 1 }
        : {}),
    });

    const namedItems =
      view &&
      row.keys.kind === "named" &&
      row.reorderable !== true &&
      typeof grows === "string" &&
      schema.selector?.group !== path
        ? new Map<string, ElaboratedItem[]>()
        : undefined;
    const membersStart = items.length;
    const memberRows = (row.member ?? []).filter(
      (item) => item.kind !== "state" && item.kind !== "editor",
    ).length;
    /** Emit one member; returns whether it is in use (a stored value or a wire). */
    const member = (
      position: number,
      key: string,
      ghost: boolean,
      dormant = false,
    ): boolean => {
      if (
        options.inputPort !== undefined &&
        options.inputPort !== `${path}.${key}` &&
        !options.inputPort.startsWith(`${path}.${key}.`)
      )
        return false;
      membersVisited++;
      const frames = ghost
        ? [
            ...(scope.frames ?? []),
            frameFor(offered.slice(0, position - storedCount + 1)),
          ]
        : scope.frames;
      const required =
        scope.required &&
        (!row.optionalAfterMinimum || position < row.minMembers);
      const label = memberLabelOf(row, path, key, position, scope);
      const memberScope: Scope = {
        ...scope,
        ...(countConditions === undefined ? {} : { countConditions }),
        required,
        ghost: scope.ghost || ghost,
        dormant: scope.dormant || dormant,
        ...(!mirrorAvailable ? { mirrorUnavailable: true as const } : {}),
        ...(dormant && !census
          ? { kept: t("canvas.hover.kept.outsideCount") }
          : {}),
        origin: {
          kind: "member",
          construct: path,
          ordinal: position,
          key,
          ...(ghost ? { ghost: true } : {}),
        },
        ancestry: [
          ...scope.ancestry,
          {
            construct: path,
            member: key as DynamicMemberId,
            ordinal: position,
            ...(ghost ? { ghost: true, synthetic: true } : {}),
          },
        ],
        ...(frames !== undefined ? { frames } : {}),
        ...(row.independentTypes ? { typeMember: `${path}.${key}` } : {}),
      };
      const before = items.length;
      if (row.value !== undefined) {
        const valueScope: Scope = {
          ...memberScope,
          prefix: `${path}.`,
          formulaFrames: [
            ...scope.formulaFrames,
            {
              prefix: `${path}.`,
              rows: EMPTY_OPTION_ROWS,
              index: position,
              key,
            },
          ],
        };
        if (row.value.kind === "input")
          emitInput(
            { ...row.value, id: key },
            `${path}.${key}`,
            valueScope,
            label,
          );
        else
          emitOutput(
            { ...row.value, id: key },
            `${path}.${key}`,
            valueScope,
            label,
          );
      } else {
        const prefix = `${path}.${key}.`;
        const memberRowsList = row.member ?? EMPTY_OPTION_ROWS;
        const fill = (boxes: readonly string[], inMemberBox: boolean): void =>
          rows(memberRowsList, {
            ...memberScope,
            prefix,
            labelPrefix: label,
            inMemberBox,
            boxes,
            formulaFrames: [
              ...scope.formulaFrames,
              { prefix, rows: memberRowsList, index: position, key },
            ],
          });
        // A member of more than one drawn row gets a box of its own.
        if (memberRows > 1) {
          box(
            {
              kind: "box",
              id: `member:${path}.${key}`,
              box: "member",
              construct: path,
              label: label.charAt(0).toUpperCase() + label.slice(1),
              member: key,
              ordinal: position,
              ...(ghost ? { ghost: true as const } : {}),
              ...boxed(scope),
            },
            (boxes) => fill(boxes, true),
          );
        } else {
          fill(scope.boxes, false);
        }
      }
      const emitted = items.slice(before);
      if (
        ghost &&
        !scope.hidden &&
        emitted.length === 0 &&
        position === storedCount + offered.length - 1
      ) {
        push({
          kind: "growth",
          construct: path,
          side:
            holdsOutput &&
            !memberRowsOf(row).some((item) => item.kind === "input")
              ? "output"
              : "input",
          label: growthLabel,
          frames: frames!,
          ...(scope.section !== undefined ? { section: scope.section } : {}),
          ...boxed(scope),
        });
      }
      namedItems?.set(key, items.slice(before));
      return emitted.some(
        (item) =>
          (item.kind === "input" &&
            (Object.hasOwn(node.values, item.address.port) ||
              linked(item.address.port) ||
              connectivity.isInputBound?.(item.address.port))) ||
          (item.kind === "output" &&
            connectivity.isOutputConnected(item.address.port)),
      );
    };

    let allUsed = true;
    for (const [position, key] of keys.entries()) {
      if (halted) return;
      if (!member(position, key, false)) allUsed = false;
    }
    // The census reads stored later members; the interface keeps only rows
    // whose output still has a wire. Neither changes the live member list.
    if (
      typeof grows === "object" &&
      "count" in grows &&
      (census || holdsOutput)
    ) {
      const later = new Map<number, string>();
      const addresses = census
        ? [...Object.keys(node.values), ...Object.keys(node.dynamic ?? {})]
        : (connectivity.outputPorts?.() ?? []);
      for (const stored of addresses) {
        if (!stored.startsWith(`${path}.`)) continue;
        const key = stored.slice(path.length + 1).split(".")[0]!;
        const position = keyPosition(row.keys, key);
        if (
          position !== undefined &&
          position >= keys.length &&
          position < limit
        )
          later.set(position, key);
      }
      for (const [position, key] of [...later.entries()].sort(
        ([a], [b]) => a - b,
      )) {
        if (halted) return;
        if (census) member(position, key, false, true);
        else
          keep(() => {
            member(position, key, false, true);
          }, true);
      }
      if (!census && !scope.ghost && !scope.dormant && later.size > 0) {
        const message = t(
          estimatedCount
            ? "listCount.retained.estimated"
            : "listCount.retained.known",
        );
        report("elab.group.retainedOutputs", message, undefined, "warning", {
          construct: path,
          nodeMessage: message,
        });
      }
    }

    // Members the node offers beyond the stored ones: up to the minimum, and
    // one spare once every member of a group that grows by link or by a
    // filled field is in use, so a minimum of five shows five until the
    // fifth is used.
    if (!view || typeof grows !== "string" || scope.dormant) return keys.length;
    const spare =
      (grows === "link" || grows === "filled") && !scope.ghost && allUsed
        ? 1
        : 0;
    const shown = Math.min(
      limit,
      Math.max(row.minMembers, storedCount + spare),
    );
    while (storedCount + offered.length < shown) {
      const key = fresh();
      if (key === undefined) break;
      offered.push(key);
    }
    // A member the node always shows is not the user's to add: the editor stores it.
    const missing =
      Math.min(row.minMembers, storedCount + offered.length) - storedCount;
    if (!scope.ghost && missing > 0)
      unstoredMinimums[path] = frameFor(offered.slice(0, missing));
    if (membersVisited + offered.length > budget.maxMembers) {
      exhaust(
        "elab.budget.members",
        `group members exceed ${budget.maxMembers}; elaboration stopped`,
      );
      return;
    }
    for (const [index, key] of offered.entries()) {
      if (halted) return;
      member(storedCount + index, key, true);
    }
    // Reorder complete member chunks only after emission, preserving stored
    // ordinals, formula evaluation order and the spare's materialization frames.
    if (namedItems && row.keys.kind === "named") {
      items.splice(
        membersStart,
        items.length - membersStart,
        ...row.keys.names.flatMap((key) => namedItems.get(key) ?? []),
      );
    }
    if (
      grows === "button" &&
      !scope.ghost &&
      !scope.hidden &&
      storedCount + offered.length < limit
    ) {
      const key = fresh();
      if (key !== undefined) {
        push({
          kind: "growth",
          construct: path,
          side: "input",
          label: growthLabel,
          frames: [...(scope.frames ?? []), frameFor([...offered, key])],
          ...(scope.section !== undefined ? { section: scope.section } : {}),
          ...boxed(scope),
        });
      }
    }
    return storedCount + Math.max(0, missing);
  };

  const choice = (row: ChoiceSpec, path: string, scope: Scope): void => {
    if (!enter(path)) return;
    if (!scope.ghost) constructs.add(path);
    try {
      choiceBody(row, path, scope);
    } finally {
      depth--;
    }
  };

  const readingChoices = new Set<string>();
  const choiceKey = (
    row: ChoiceSpec,
    path: string,
    scope: Scope,
  ): string | undefined => {
    const keys =
      prepared !== undefined
        ? prepared.getChoice(row).keys
        : row.options.map((option) => option.key);
    const hypothetical = options.hypotheticalChoices?.[path];
    if (hypothetical !== undefined && keys.includes(hypothetical))
      return hypothetical;
    if (row.leader === undefined) {
      const storedKey = stateOf(path)?.selected;
      if (storedKey !== undefined)
        return keys.includes(storedKey)
          ? storedKey
          : row.required
            ? row.default !== undefined && keys.includes(row.default)
              ? row.default
              : keys[0]
            : undefined;
      return row.required
        ? (row.default ?? keys[0])
        : shownWhole(scope)
          ? row.default
          : undefined;
    }
    readingChoices.add(path);
    try {
      const outcome = evaluate(row.leader, scope);
      if (
        outcome.kind === "value" &&
        typeof outcome.value === "string" &&
        keys.includes(outcome.value)
      )
        return outcome.value;
      if (outcome.kind === "value" && outcome.value === null && !row.required)
        return undefined;
      return keys[0];
    } finally {
      readingChoices.delete(path);
    }
  };

  const choiceBody = (row: ChoiceSpec, path: string, scope: Scope): void => {
    const preparedChoice = prepared?.getChoice(row);
    const keys =
      preparedChoice !== undefined
        ? preparedChoice.keys
        : row.options.map((option) => option.key);
    const storedKey =
      row.leader === undefined ? stateOf(path)?.selected : undefined;
    const key = choiceKey(row, path, scope);
    // Set when an option that is not chosen reads a stored key it does not
    // offer: that place reads as its start key and stores nothing.
    let startOfPlace = false;
    const hypothetical = options.hypotheticalChoices?.[path];
    if (!(hypothetical !== undefined && keys.includes(hypothetical))) {
      if (row.leader !== undefined) {
        const stale = stateOf(path)?.selected;
        if (stale !== undefined && stale !== key) {
          report(
            "prompt.bad_dynamic_choice",
            `choice '${path}' is led by a formula; '${stale}' was stored`,
            path,
          );
          return;
        }
      } else if (storedKey !== undefined) {
        if (
          !keys.includes(storedKey) &&
          scope.dormant &&
          declaredKeys.get(row)?.includes(storedKey)
        ) {
          startOfPlace = true;
        } else if (!keys.includes(storedKey)) {
          // A stored key the pack no longer has is no pick: a required choice
          // goes to its start key and an optional one to none. Opening stores
          // that change (`selected`); the old option's values stay stored.
          startOfPlace = scope.dormant === true;
          // A shared choice is reported once; the chosen place's start key
          // replaces one an unchosen place reported first.
          const earlier = unknownChoices.get(path);
          if (earlier === undefined || (earlier.dormant && !scope.dormant)) {
            report(
              "elab.combo.removedOption",
              `option '${storedKey}' of '${literalText(row.displayName) ?? row.id}' is no longer in the pack. It is now ${key === undefined ? "none" : `'${key}'`}. The old values are kept.`,
              path,
              "warning",
              {
                construct: path,
                selected: key ?? null,
                removed: storedKey,
                row: literalText(row.displayName) ?? row.id,
              },
            );
            if (earlier !== undefined)
              diagnostics.splice(earlier.index, 1, diagnostics.pop()!);
            unknownChoices.set(path, {
              index: earlier?.index ?? diagnostics.length - 1,
              dormant: scope.dormant === true,
            });
          }
        }
      } else if (
        row.required &&
        !(shownWhole(scope) && row.default !== undefined) &&
        !view &&
        !scope.ghost &&
        !scope.dormant
      ) {
        // The editor stores a required choice's start key on every command
        // (storeStartState); a run never makes one up.
        report(
          "prompt.missing_dynamic_choice",
          `required choice '${path}' has no stored option`,
          path,
          "error",
          { choice: "option" },
        );
        return;
      }
    }
    if (row.leader !== undefined)
      scope = {
        ...scope,
        countConditions: [
          ...(scope.countConditions ?? []),
          {
            formula: row.leader,
            context: contextOf(scope),
            value: key ?? null,
          },
        ],
      };
    if (scope.countConditions !== undefined)
      countPathConditions[path] = scope.countConditions;
    if (!startOfPlace) {
      const nextChosen = key ?? null;
      if (!chosen.has(path) || chosen.get(path) !== nextChosen)
        chosenRevision++;
      chosen.set(path, nextChosen);
    }
    const inRun = !scope.ghost && !scope.dormant;
    if (inRun && scope.kept === undefined)
      formulaDefaults.set(path, key ?? null);
    if (key !== undefined && inRun) choices[path] = key;
    if (
      key !== undefined &&
      inRun &&
      row.required &&
      row.leader === undefined &&
      storedKey === undefined
    )
      unstoredChoices[path] = key;
    // A kept walk draws the wired rows of a choice, not its dropdown.
    if (row.leader === undefined && scope.kept === undefined) {
      const label = labelOf(row.displayName, row.id, scope);
      const tooltip = answer(row.tooltip, scope, "string");
      const switched =
        preparedChoice !== undefined
          ? preparedChoice.switched
          : isSwitchChoice(row);
      const widget: WidgetSpec =
        preparedChoice !== undefined
          ? preparedChoice.selectorWidget
          : (() => {
              const startKey = row.required
                ? (row.default ?? keys[0])
                : undefined;
              const optionLabel = (optionKey: string): string =>
                row.options.find((option) => option.key === optionKey)?.label ??
                optionKey;
              return switched
                ? {
                    widgetType: "BOOLEAN",
                    options: {
                      labelOn: optionLabel("on"),
                      labelOff: optionLabel("off"),
                    },
                    default: startKey === "on",
                  }
                : {
                    widgetType: "COMBO",
                    options: {
                      options: row.options.map((option) =>
                        option.label !== undefined || option.info !== undefined
                          ? {
                              value: option.key,
                              ...(option.label !== undefined
                                ? { label: option.label }
                                : {}),
                              ...(option.info !== undefined
                                ? { info: option.info }
                                : {}),
                            }
                          : option.key,
                      ),
                    },
                    ...(startKey !== undefined ? { default: startKey } : {}),
                  };
            })();
      const selector: InputSpec = {
        kind: "input",
        id: row.id,
        type:
          preparedChoice !== undefined
            ? preparedChoice.selectorType
            : { kind: "concrete", name: switched ? "BOOLEAN" : "COMBO" },
        optional: !row.required,
        displayName: label,
        socketless: true,
        widget,
        ...(row.hidden ? { hidden: true as const } : {}),
        ...(tooltip ? { tooltip } : {}),
      };
      if (!claim(emittedInputs, activeInputs, path, scope)) {
        exhaust(
          "elab.projectedNamespaceCollision",
          `projected input namespace collision at '${path}'`,
        );
        return;
      }
      push({
        kind: "input",
        address: { port: path },
        spec: {
          ...selector,
          id: path,
          ...(scope.labelPrefix !== undefined
            ? { displayName: `${scope.labelPrefix} ${label}` }
            : {}),
          ...(scope.section !== undefined ? { section: scope.section } : {}),
          ...(scope.hidden ? { hidden: true as const } : {}),
        },
        ...(scope.inMemberBox && scope.labelPrefix !== undefined
          ? { ownLabel: label }
          : {}),
        origin: {
          kind: "selector",
          construct: path,
          ...(key !== undefined ? { selected: key } : {}),
        },
        ...(answer(row.disabled, scope, "boolean") === true
          ? { disabled: true as const }
          : {}),
        ...(key !== undefined
          ? { derivedValue: switched ? key === "on" : key }
          : {}),
        ...(scope.kept !== undefined ? { kept: scope.kept } : {}),
        ...(readingLookups?.size
          ? { lookupDependencies: [...readingLookups] }
          : {}),
        ...(scope.ancestry.length > 0 ? { ancestry: scope.ancestry } : {}),
        ...(scope.frames !== undefined ? { materialize: scope.frames } : {}),
        ...boxed(scope),
      });
    }
    const shared =
      preparedChoice !== undefined
        ? preparedChoice.shared
        : new Map(
            row.shared
              .filter((item) => item.kind !== "row")
              .map((item) => [(item as { id: string }).id, item]),
          );
    const every =
      preparedChoice !== undefined
        ? preparedChoice.every
        : choiceScopeRows(row);
    for (const option of row.options) {
      const active = option.key === key;
      if (!active && !census) continue;
      // The option's formulas read the other options' rows as unknown.
      let hiddenNames: ReadonlySet<string>;
      if (preparedChoice !== undefined) {
        hiddenNames = preparedChoice.optionsByKey.get(option.key)!.hidden;
      } else {
        const kept = scopeNamesOf(optionRows(row, option.key)).names;
        hiddenNames = new Set(
          [...scopeNamesOf(every).names.keys()].filter(
            (name) => !kept.has(name),
          ),
        );
      }
      const frame: FormulaFrame = {
        prefix: `${path}.`,
        rows: every,
        hidden: hiddenNames,
      };
      const fill = (boxes: readonly string[]): void =>
        rows(option.rows, {
          ...scope,
          prefix: `${path}.`,
          // A hidden choice hides its option's rows too; they are still stored and run.
          hidden: scope.hidden || row.hidden === true,
          ...(row.hidden === true
            ? { hiddenByDeclaration: true as const }
            : {}),
          dormant: scope.dormant || !active,
          ...(!active ? { inactiveOption: true as const } : {}),
          origin: { kind: "branch", construct: path, option: option.key },
          shared,
          boxes,
          formulaFrames: [...scope.formulaFrames, frame],
        });
      // The chosen option's rows hang in a box under the dropdown that picks
      // it. A choice led by a formula, or hidden, draws no dropdown and so no box.
      if (
        active &&
        row.leader === undefined &&
        !scope.hidden &&
        row.hidden !== true
      ) {
        box(
          {
            kind: "box",
            id: `option:${path}`,
            box: "option",
            construct: path,
            label: headingOf(option.label, option.key, scope),
            ...boxed(scope),
          },
          fill,
        );
      } else {
        fill(scope.boxes);
      }
    }
    // After the chosen option's rows: rows of other options that keep a wire.
    const chosenLabel =
      key === undefined
        ? t("canvas.hover.kept.none")
        : (row.options.find((option) => option.key === key)?.label ?? key);
    const reason = t("canvas.hover.kept.choice", {
      label: labelOf(row.displayName, row.id, scope),
      value: chosenLabel,
    });
    keep(() => {
      for (const option of row.options) {
        if (option.key === key) continue;
        rows(option.rows, {
          ...scope,
          prefix: `${path}.`,
          hidden: scope.hidden || row.hidden === true,
          dormant: true,
          origin: { kind: "branch", construct: path, option: option.key },
          shared,
          formulaFrames: [
            ...scope.formulaFrames,
            { prefix: `${path}.`, rows: every },
          ],
          kept: reason,
        });
      }
    });
  };

  const typeChoice = (
    row: TypeChoiceSpec,
    path: string,
    scope: Scope,
  ): void => {
    if (!enter(path)) return;
    if (!scope.ghost) constructs.add(path);
    try {
      typeChoiceBody(row, path, scope);
    } finally {
      depth--;
    }
  };

  const variantKey = (
    row: TypeChoiceSpec,
    path: string,
    scope: Scope,
  ): string | undefined =>
    !view && row.default !== undefined && !stored(path) && !shownWhole(scope)
      ? row.default
      : (stateOf(path)?.selected ??
        row.default ??
        (view ? row.variants?.[0]?.key : undefined));

  const readingVariants = new Set<string>();
  /** Follow effective declarations, including Use overrides, without depending on emitted row order. */
  const selectedVariant = (path: string, caller: Scope): string | undefined => {
    const placed = (
      list: readonly OptionRow[],
      shared: ReadonlyMap<string, BodyRow>,
    ): BodyRow[] =>
      list.flatMap((row): BodyRow[] => {
        if (row.kind === "use") {
          const target = shared.get(row.id);
          return target === undefined
            ? []
            : [
                prepared !== undefined
                  ? prepared.applyUse(target, row)
                  : applyUse(target, row),
              ];
        }
        return row.kind === "section" || row.kind === "row"
          ? placed(row.rows, shared)
          : [row];
      });
    const walk = (
      list: readonly OptionRow[],
      scope: Scope,
      parts: readonly string[],
    ): string | undefined => {
      for (const row of getScopeRows(list)) {
        if (!("id" in row) || row.id !== parts[0]) continue;
        const here = scope.prefix + row.id;
        if (row.kind === "typeChoice") {
          const key = variantKey(row, here, scope);
          const variant = row.variants?.find((item) => item.key === key);
          if (variant === undefined) return undefined;
          if (parts.length === 1) return key;
          const inner = [...row.rows, ...variant.rows];
          return walk(
            inner,
            {
              ...scope,
              prefix: `${here}.`,
              formulaFrames: [
                ...scope.formulaFrames,
                { prefix: `${here}.`, rows: inner },
              ],
            },
            parts.slice(1),
          );
        }
        if (row.kind === "choice" && parts.length > 1) {
          if (readingChoices.has(here)) return undefined;
          const key = choiceKey(row, here, scope);
          const option = row.options.find((item) => item.key === key);
          if (option === undefined) return undefined;
          const inner = placed(
            option.rows,
            new Map(
              row.shared
                .filter(
                  (item): item is BodyRow & { id: string } => "id" in item,
                )
                .map((item) => [item.id, item]),
            ),
          );
          return walk(
            inner,
            {
              ...scope,
              prefix: `${here}.`,
              formulaFrames: [
                ...scope.formulaFrames,
                { prefix: `${here}.`, rows: inner },
              ],
            },
            parts.slice(1),
          );
        }
        if (
          row.kind === "group" &&
          row.member !== undefined &&
          parts.length > 2
        ) {
          const keys =
            typeof row.grows === "object" && "count" in row.grows
              ? countedMembers(row, scope).keys
              : membersFor(here);
          const key = parts[1]!;
          if (!keys.includes(key)) return undefined;
          const index = keyPosition(row.keys, key);
          if (index === undefined) return undefined;
          const prefix = `${here}.${key}.`;
          return walk(
            row.member,
            {
              ...scope,
              prefix,
              formulaFrames: [
                ...scope.formulaFrames,
                { prefix, rows: row.member, index, key },
              ],
            },
            parts.slice(2),
          );
        }
        return undefined;
      }
      return undefined;
    };
    const first = caller.formulaFrames[0]!;
    if (readingVariants.has(path)) return undefined;
    readingVariants.add(path);
    try {
      return walk(
        first.rows,
        { ...caller, prefix: first.prefix, formulaFrames: [first] },
        path.slice(first.prefix.length).split("."),
      );
    } finally {
      readingVariants.delete(path);
    }
  };

  const typeChoiceBody = (
    row: TypeChoiceSpec,
    path: string,
    scope: Scope,
  ): void => {
    const label = labelOf(row.displayName, row.id, scope);
    const tooltip = answer(row.tooltip, scope, "string") || undefined;
    const base: InputSpec = {
      kind: "input",
      id: row.id,
      type: slotTypeOf(row),
      optional: true,
      ...(row.acceptsEdits ? { acceptsEdits: true as const } : {}),
      displayName: label,
      ...(tooltip !== undefined ? { tooltip } : {}),
    };
    const dependents = (
      list: readonly BodyRow[],
      variant: string | undefined,
      dormant: boolean,
      kept?: string,
    ): void => {
      rows(list, {
        ...scope,
        prefix: `${path}.`,
        dormant: scope.dormant || dormant,
        ...(dormant ? { inactiveOption: true as const } : {}),
        ...(kept !== undefined ? { kept } : {}),
        origin: {
          kind: "dependent",
          construct: path,
          ...(variant !== undefined ? { variant } : {}),
        },
        formulaFrames: [
          ...scope.formulaFrames,
          {
            prefix: `${path}.`,
            rows:
              prepared !== undefined
                ? prepared.getTypeChoiceRows(row, variant, true)
                : [
                    ...row.rows,
                    ...(row.variants?.find((item) => item.key === variant)
                      ?.rows ?? []),
                  ],
          },
        ],
      });
    };
    if (row.variants === undefined) {
      emitInput(base, path, scope, undefined, {
        origin: { kind: "slot", construct: path },
      });
      if (stored(path) || census)
        dependents(row.rows, undefined, !stored(path));
      else
        keep(() =>
          dependents(
            row.rows,
            undefined,
            true,
            t("canvas.hover.kept.unwired", { label }),
          ),
        );
      return;
    }
    const variants = row.variants.map(({ key, type }) => ({ key, type }));
    const key = variantKey(row, path, scope);
    const variant = row.variants.find((item) => item.key === key);
    if (key !== undefined && variant === undefined) {
      // A stored variant the pack no longer has is no pick; opening clears it.
      report(
        "elab.slot.removedVariant",
        `variant '${key}' of '${literalText(row.displayName) ?? row.id}' is no longer in the pack. ${row.required ? "Pick a variant before running." : "Nothing is selected now."} The old values are kept.`,
        path,
        "warning",
        {
          construct: path,
          selected: null,
          removed: key,
          row: literalText(row.displayName) ?? row.id,
        },
      );
    }
    if (
      variant === undefined &&
      row.required &&
      !view &&
      !scope.ghost &&
      !scope.dormant
    ) {
      report(
        "prompt.missing_dynamic_choice",
        `required type choice '${path}' has no stored variant`,
        path,
        "error",
        { choice: "type" },
      );
    }
    const active = stored(path);
    const inRun = !scope.ghost && !scope.dormant;
    if (variant !== undefined && inRun && stateOf(path)?.selected === undefined)
      unstoredChoices[path] = variant.key;
    if (variant !== undefined && active && inRun) choices[path] = variant.key;
    if (
      (variant !== undefined && active) ||
      row.required ||
      view ||
      census ||
      linked(path)
    ) {
      emitInput(
        {
          ...base,
          type: variant?.type ?? base.type,
          ...(variant?.acceptsEdits ? { acceptsEdits: true as const } : {}),
          ...(variant === undefined &&
          base.type.kind === "concrete" &&
          row.variants.some((item) => item.type.kind === "list")
            ? { acceptsList: true }
            : {}),
          optional: variant === undefined || !active ? !row.required : false,
        },
        path,
        (variant === undefined && !census && !linked(path)) ||
          (!active && !row.required && !view)
          ? { ...scope, dormant: true }
          : scope,
        undefined,
        {
          origin: {
            kind: "slot",
            construct: path,
            variants,
            ...(variant !== undefined &&
            (stateOf(path)?.selected !== undefined || row.default !== undefined)
              ? { selected: variant.key }
              : {}),
            ...(row.typeVariable !== undefined
              ? { typeTemplateId: row.typeVariable }
              : {}),
            ...(!view &&
            row.default !== undefined &&
            !stored(path) &&
            !shownWhole(scope)
              ? { defaulted: true }
              : {}),
          },
        },
      );
    }
    const disconnectedReason = t("canvas.hover.kept.unwired", { label });
    if (variant !== undefined) {
      if (active || census || view)
        dependents(
          [...row.rows, ...variant.rows],
          variant.key,
          !active && !view,
        );
      else
        keep(() =>
          dependents(
            [...row.rows, ...variant.rows],
            variant.key,
            true,
            disconnectedReason,
          ),
        );
    }
    // After the current type's rows: rows of other types that keep a wire.
    const keptReason = active
      ? t("canvas.hover.kept.choice", {
          label,
          value:
            variant === undefined ? t("canvas.hover.kept.notSet") : variant.key,
        })
      : disconnectedReason;
    keep(() => {
      for (const item of row.variants!) {
        if (item !== variant)
          dependents(
            [...(variant === undefined ? row.rows : []), ...item.rows],
            item.key,
            true,
            keptReason,
          );
      }
    });
    if (census) {
      for (const item of row.variants) {
        if (item !== variant)
          dependents(
            [...(variant === undefined ? row.rows : []), ...item.rows],
            item.key,
            true,
          );
      }
    }
  };

  /** The description stored under the row's own id, and one row per entry. */
  const described = (row: DescribedSpec, path: string, scope: Scope): void => {
    if (!enter(path)) return;
    try {
      emitInput(
        {
          kind: "input",
          id: row.id,
          type: { kind: "concrete", name: "STRING" },
          optional: true,
          hidden: true,
          socketless: true,
        },
        path,
        scope,
      );
      if (linked(path)) {
        report(
          "elab.outputDescriptors.linkedSource",
          `described '${path}': the description is a stored value, not a wire`,
          path,
        );
        return;
      }
      const raw = Object.hasOwn(node.values, path)
        ? node.values[path]
        : shownWhole(scope)
          ? row.default
          : undefined;
      const parsed = describedEntries(
        row,
        raw === undefined || raw === null ? undefined : raw,
        path,
      );
      if (typeof parsed === "string") {
        report("elab.outputDescriptors.invalid", parsed, path);
        return;
      }
      for (const entry of parsed) {
        const kind = row.kinds.find(
          (candidate) => candidate.id === entry.kind,
        )!;
        const entryPath = `${path}.${entry.id}`;
        if (kind.kind === "output") {
          emitOutput({ ...kind, id: entry.id }, entryPath, scope, entry.label);
          continue;
        }
        let spec: InputSpec = { ...kind, id: entry.id };
        const fallback = Object.hasOwn(row.entryDefaults ?? {}, entry.id)
          ? row.entryDefaults![entry.id]
          : entry.default;
        if (kind.widget !== undefined) {
          const options: Record<string, unknown> = { ...kind.widget.options };
          for (const [field, value] of Object.entries(entry.fields))
            options[field] = value;
          spec = {
            ...spec,
            widget: {
              ...kind.widget,
              options,
              ...(fallback !== undefined ? { default: fallback as Json } : {}),
            },
          };
        } else if (fallback !== undefined) {
          spec = { ...spec, ext: { ...spec.ext, default: fallback } };
        }
        emitInput(spec, entryPath, scope, entry.label);
      }
    } finally {
      depth--;
    }
  };

  const topScope: Scope = {
    prefix: "",
    required: true,
    ghost: false,
    dormant: false,
    hidden: false,
    origin: { kind: "static" },
    ancestry: [],
    boxes: [],
    formulaFrames: [{ prefix: "", rows: schema.body }],
  };
  rows(schema.body, topScope);

  /**
   * The fields a rule's check reads, by flattened id, its derived formulas
   * included: a column of a group's members reads each member's field.
   */
  const fieldsRead = (text: string): string[] => {
    const names =
      prepared !== undefined
        ? prepared.topScopeNode.ensure().names
        : framesNamesOf([schema.body]);
    let read: ReadonlySet<string>;
    try {
      read =
        prepared !== undefined
          ? prepared.topScopeNode.parse(text, false).uses().names
          : Formula.parse(text, {
              names: names.names,
              inputs: names.inputs,
              assets: names.assets,
              typeChoices: names.typeChoices,
              tables,
              derived,
            }).uses().names;
    } catch (error) {
      if (error instanceof FormulaRefused) return [];
      throw error;
    }
    const inputs = new Set(
      items.flatMap((item) =>
        item.kind === "input" && !statePaths.has(item.address.port)
          ? [item.address.port]
          : [],
      ),
    );
    const fields = new Set<string>();
    for (const name of read) {
      const kind = names.names.get(name);
      if (kind === undefined || kind === "opaque" || kind === "group") continue;
      if (!kind.endsWith("[]")) {
        if (names.inputs.has(name)) fields.add(name);
        continue;
      }
      const dot = name.lastIndexOf(".");
      for (const key of membersFor(name.slice(0, dot))) {
        const path = `${name.slice(0, dot)}.${key}${name.slice(dot)}`;
        if (inputs.has(path)) fields.add(path);
      }
    }
    return [...fields];
  };

  // Unknown checks pass. Omitted severity keeps the fix-derived behavior,
  // including revealing the one referenced hidden field. Explicit warnings
  // are diagnostic-only and do not change which fields are shown.
  if (!census && !halted) {
    for (const [index, rule] of (schema.validate ?? []).entries()) {
      const outcome = evaluate(rule.check.formula, topScope);
      if (outcome.kind !== "value" || outcome.value !== false) continue;
      const fields = fieldsRead(rule.check.formula);
      if (fields.length === 1 && rule.severity !== "warning")
        problems.add(fields[0]!);
      const message =
        answer(rule.message, topScope, "string") ||
        "The input does not satisfy this rule.";
      diagnostics.push(
        diag(
          rule.severity ?? (rule.fix.length > 0 ? "warning" : "error"),
          "schema",
          "node.rule.failed",
          message,
          {
            data: { rule: index, hasFix: rule.fix.length > 0, fields },
            ...(fields.length === 1 && options.nodeId !== undefined
              ? {
                  anchor: {
                    port: { node: options.nodeId, port: asPortId(fields[0]!) },
                  },
                }
              : {}),
          },
        ),
      );
    }
  }

  const suffix =
    census || halted
      ? undefined
      : Array.from(
          answer(schema.titleSuffix, topScope, "string")
            ?.replace(/\r\n|\r|\n/g, " ")
            .trim() ?? "",
        )
          .slice(0, 64)
          .join("");

  if (census && !halted && options.inputPort === undefined) {
    for (const key of Object.keys(node.dynamic ?? {})) {
      if (!readState.has(key))
        report(
          "elab.dynamic.unknownState",
          `'${key}' is no longer part of this node. What was stored for it is kept in the file.`,
          key,
          "error",
          { construct: key },
        );
    }
  }

  const additionalType = schema.additionalInputs;
  // A box or a state of the top scope owns its id and the ids under it.
  const reserved =
    prepared !== undefined
      ? prepared.reservedIds
      : scopeRowsOf(schema.body)
          .filter(
            (row) =>
              row.kind === "group" ||
              row.kind === "choice" ||
              row.kind === "typeChoice" ||
              row.kind === "described" ||
              row.kind === "state",
          )
          .map((row) => (row as { id: string }).id);
  for (const id of node.additionalInputs ?? []) {
    if (halted) break;
    if (additionalType === undefined) {
      report(
        "elab.additionalInput.closed",
        "This node does not declare additional inputs.",
        id,
      );
      break;
    }
    if (
      !id ||
      id.includes("\0") ||
      emittedInputs.has(id) ||
      reserved.some((root) => id === root || id.startsWith(`${root}.`))
    ) {
      report(
        "elab.additionalInput.reserved",
        `Additional input '${id}' conflicts with a declared input or box.`,
        id,
      );
      continue;
    }
    emittedInputs.add(id);
    push({
      kind: "input",
      address: { port: id },
      apiName: id,
      spec: {
        kind: "input",
        id,
        type: scopeType(additionalType, id),
        optional: true,
      },
      origin: { kind: "static" },
    });
  }

  const projectRecord = (
    inputId: string,
    source: TypeExpr | undefined,
    onRemoved?: (message?: string) => void,
  ): TypeExpr | undefined => {
    let selector = items.find(
      (item) => item.kind === "input" && item.spec.id === inputId,
    );
    if (source?.kind === "record" && selector?.kind === "input") {
      const index = items.indexOf(selector);
      selector = { ...selector, recordSelectionSource: source };
      items[index] = selector;
    }
    const stored = Object.hasOwn(node.values, inputId)
      ? node.values[inputId]
      : selector?.kind === "input"
        ? readWhenUnset(selector.spec)
        : undefined;
    try {
      if (
        source?.kind !== "record" ||
        typeof stored !== "string" ||
        linked(inputId)
      )
        throw new Error(
          "Record selection requires a declared record and a stored field path.",
        );
      const selection: unknown = JSON.parse(stored);
      const saved =
        typeof selection === "object" &&
        selection !== null &&
        !Array.isArray(selection)
          ? (selection as Record<string, unknown>)
          : undefined;
      const path =
        saved === undefined &&
        Array.isArray(selection) &&
        selection.length === 0 &&
        source.fields.length > 0
          ? [
              [...source.fields].sort((a, b) =>
                a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
              )[0]!.id,
            ]
          : saved === undefined
            ? selection
            : saved["path"];
      if (
        saved === undefined &&
        Array.isArray(path) &&
        path.length === 0 &&
        source.fields.length === 0
      ) {
        if (selector?.kind === "input" && selector.spec.widget !== undefined) {
          const options = { ...selector.spec.widget.options };
          delete options["options"];
          items[items.indexOf(selector)] = {
            ...selector,
            disabled: true,
            inert: true,
            derivedValue: "",
            spec: {
              ...selector.spec,
              widget: {
                ...selector.spec.widget,
                options: {
                  ...options,
                  placeholder: t("canvas.record.noFields"),
                },
              },
            },
          };
        }
        onRemoved?.();
        return { kind: "wildcard" };
      }
      if (
        !Array.isArray(path) ||
        path.length === 0 ||
        !path.every((key) => typeof key === "string" && key !== "")
      )
        throw new Error(
          "Record selection requires a nonempty path of stable field IDs.",
        );
      const oldType =
        saved === undefined
          ? undefined
          : typeExprFromDinksterWire(saved["type"]);
      if (oldType !== undefined && canonicalTypeIdOf(oldType) === undefined)
        throw new Error("Saved record selection requires a resolved type.");
      if (saved !== undefined && typeof saved["name"] !== "string")
        throw new Error("Saved record selection requires a field name.");
      let current: TypeExpr | undefined = source;
      const names: string[] = [];
      for (const key of path) {
        const field: RecordField | undefined =
          current?.kind === "record"
            ? current.fields.find((field) => field.id === key)
            : undefined;
        if (field !== undefined) names.push(field.name);
        current = field?.type;
      }
      const fits =
        current !== undefined &&
        (oldType === undefined || recordFieldTypeFits(current, oldType));
      if (selector?.kind === "input" && selector.spec.widget !== undefined) {
        const widget = selector.spec.widget;
        const choices = normalizedComboOptions(widget);
        const matching = choices.find((option) => {
          if (typeof option.value !== "string") return false;
          try {
            const candidate = JSON.parse(option.value);
            if (
              candidate === null ||
              Array.isArray(candidate) ||
              typeof candidate.name !== "string" ||
              !Array.isArray(candidate.path)
            )
              return false;
            const declared = typeExprFromDinksterWire(candidate.type);
            return (
              current !== undefined &&
              recordFieldTypeFits(current, declared) &&
              recordFieldTypeFits(declared, current) &&
              candidate.path.length === path.length &&
              candidate.path.every(
                (key: unknown, index: number) => key === path[index],
              )
            );
          } catch {
            return false;
          }
        });
        if (
          !census &&
          view &&
          fits &&
          (saved === undefined || !Object.hasOwn(node.values, inputId)) &&
          typeof matching?.value === "string"
        ) {
          unstoredRecordSelections[inputId] = matching.value;
        }
        if (fits || oldType !== undefined) {
          const label = fits
            ? names.join(" / ")
            : `${saved!["name"]} (removed)`;
          const shown = { value: stored, label };
          const presented =
            fits && matching !== undefined
              ? choices.map((option) => (option === matching ? shown : option))
              : [...choices.filter((option) => option.value !== stored), shown];
          const candidates = choices.flatMap((option) => {
            if (typeof option.value !== "string") return [];
            try {
              const candidate = JSON.parse(option.value);
              return Array.isArray(candidate.path) &&
                typeof candidate.name === "string"
                ? [{ ...option, path: candidate.path as string[] }]
                : [];
            } catch {
              return [];
            }
          });
          const rows: NonNullable<
            ElaboratedInput["recordSelectionRows"]
          >[number][] = [];
          let record: TypeExpr = source;
          let recordName = recordTypeLabel(source);
          let parent: Json = stored;
          for (let depth = 0; record.kind === "record"; depth++) {
            const prefix = path.slice(0, depth);
            const options: { value: Json; label: string }[] = candidates
              .filter(
                (candidate) =>
                  candidate.path.length === depth + 1 &&
                  prefix.every((key, index) => key === candidate.path[index]),
              )
              .map((candidate) => ({
                value: candidate.value,
                label:
                  record.kind === "record"
                    ? (record.fields.find(
                        (field) => field.id === candidate.path[depth],
                      )?.name ?? candidate.label)
                    : candidate.label,
              }));
            if (depth > 0)
              options.unshift({
                value: parent,
                label: t("canvas.record.wholeRecord"),
              });
            const field: RecordField | undefined = record.fields.find(
              (field) => field.id === path[depth],
            );
            const selected = options.find((option) => {
              if (typeof option.value !== "string") return false;
              try {
                return JSON.parse(option.value).path[depth] === path[depth];
              } catch {
                return false;
              }
            });
            let value: Json = selected?.value ?? parent;
            if (
              depth < path.length &&
              (field === undefined ||
                field.type.kind !== "record" ||
                depth === path.length - 1)
            ) {
              const oldName = String(saved?.["name"] ?? names.join(" / "))
                .split(" / ")
                .slice(depth)
                .join(" / ");
              const final = {
                value: stored,
                label: fits ? field!.name : `${oldName} (removed)`,
              };
              const at = options.findIndex((option) =>
                fits ? option === selected : option.value === stored,
              );
              if (at >= 0) options[at] = final;
              else options.push(final);
              value = stored;
            }
            rows.push({ record: recordName, value, options });
            if (
              field === undefined ||
              depth >= path.length ||
              field.type.kind !== "record" ||
              (!fits && depth === path.length - 1)
            )
              break;
            parent = value;
            record = field.type;
            recordName = field.name;
          }
          const index = items.indexOf(selector);
          const declaredDefault = readWhenUnset(selector.spec);
          let defaultValue = declaredDefault;
          if (typeof declaredDefault === "string") {
            try {
              const declared = JSON.parse(declaredDefault);
              const defaultPath = Array.isArray(declared)
                ? declared
                : declared.path;
              defaultValue =
                candidates.find(
                  (candidate) =>
                    Array.isArray(defaultPath) &&
                    candidate.path.length === defaultPath.length &&
                    candidate.path.every(
                      (key, depth) => key === defaultPath[depth],
                    ),
                )?.value ?? declaredDefault;
            } catch {
              /* A malformed declaration keeps its ordinary validation problem. */
            }
          }
          items[index] = {
            ...selector,
            ...(Array.isArray(widget.options["options"])
              ? { recordSelectionRows: rows }
              : {}),
            spec: {
              ...selector.spec,
              widget: {
                ...widget,
                default: defaultValue,
                options: { ...widget.options, options: presented },
              },
            },
          };
        }
      }
      if (fits) return current!;
      if (oldType === undefined)
        throw new Error("The selected record field is no longer declared.");
      const message =
        current === undefined
          ? t("canvas.hover.kept.fieldRemoved", {
              name: saved!["name"] as string,
            })
          : t("canvas.hover.kept.fieldChanged", {
              name: saved!["name"] as string,
              oldType: String(canonicalTypeIdOf(oldType)),
              newType: String(canonicalTypeIdOf(current)),
            });
      diagnostics.push(
        diag("warning", "schema", "record-field-removed", message, {
          ...(options.nodeId === undefined
            ? {}
            : {
                anchor: {
                  port: { node: options.nodeId, port: asPortId(inputId) },
                },
              }),
          data: {
            input: inputId,
            oldType,
            ...(current === undefined ? {} : { newType: current }),
          },
        }),
      );
      onRemoved?.(message);
      return oldType;
    } catch (error) {
      report(
        "elab.record.selection",
        error instanceof Error
          ? error.message
          : "Invalid record field selection.",
        inputId,
      );
      return undefined;
    }
  };
  const project = (
    type: TypeExpr,
    onRemoved?: (message?: string) => void,
  ): TypeExpr => {
    if (type.kind === "record_field") {
      const source = items.find(
        (item) => item.kind === "input" && item.spec.id === type.input,
      );
      return (
        projectRecord(
          type.index,
          source?.kind === "input" ? source.spec.type : undefined,
          onRemoved,
        ) ?? type
      );
    }
    if (type.kind === "tuple_element") {
      const input = items.find(
        (item) => item.kind === "input" && item.spec.id === type.input,
      );
      const element =
        type.element ?? (input?.kind === "input" ? input.spec.type : undefined);
      const selector = typeof type.index === "string" ? type.index : undefined;
      const spec =
        selector === undefined
          ? undefined
          : prepared !== undefined
            ? prepared.topInputsById.get(selector)
            : scopeRowsOf(schema.body).find(
                (row) => row.kind === "input" && row.id === selector,
              );
      const index =
        selector === undefined
          ? type.index
          : Object.hasOwn(node.values, selector)
            ? node.values[selector]
            : spec?.kind === "input"
              ? readWhenUnset(spec)
              : undefined;
      if (
        element === undefined ||
        typeof index !== "number" ||
        !Number.isSafeInteger(index) ||
        (selector !== undefined && linked(selector))
      ) {
        report(
          "elab.tuple.literalIndex",
          "Tuple selection requires a stored integer index and a declared tuple input.",
          selector,
        );
        return type;
      }
      return { kind: "tuple_element", element, index };
    }
    if (type.kind === "tuple")
      return {
        ...type,
        elements: type.elements.map((element) => project(element, onRemoved)),
      };
    if (type.kind === "list" || type.kind === "asset" || type.kind === "stream")
      return { ...type, element: project(type.element, onRemoved) };
    return type;
  };
  for (const [index, item] of items.entries()) {
    if (item.kind === "output") {
      let kept: string | undefined;
      const type = project(item.spec.type, (message) => {
        if (message !== undefined) kept = message;
      });
      items[index] = {
        ...item,
        spec: {
          ...item.spec,
          type,
          ...(kept === undefined
            ? {}
            : {
                optional: true,
                ...(!connectivity.isOutputConnected(item.address.port, "port")
                  ? { hidden: true as const }
                  : {}),
              }),
        },
        ...(kept === undefined ? {} : { kept }),
      };
    } else if (
      item.kind === "input" &&
      item.spec.type.kind === "record_field"
    ) {
      let removed = false;
      const type = project(item.spec.type, () => {
        removed = true;
      });
      const widget =
        item.spec.widget ??
        primitiveWidgetFor(type, item.spec.ext?.["default"]);
      items[index] = {
        ...item,
        spec: {
          ...item.spec,
          type,
          ...(widget === undefined ? {} : { widget }),
          ...(removed ? { optional: true } : {}),
        },
      };
    } else if (
      item.kind === "input" &&
      item.spec.recordSelectionSource !== undefined
    ) {
      projectRecord(item.spec.id, item.spec.recordSelectionSource);
    }
  }

  const chunkSafe = schema.chunkSafe;
  const covered =
    chunkSafe?.applies === undefined ||
    Object.entries(chunkSafe.applies).every(([id, keys]) => {
      const key = chosen.get(id);
      return typeof key === "string" && keys.includes(key);
    });
  if (chunkSafe && !covered) {
    for (const [index, item] of items.entries()) {
      if (
        item.kind !== "input" ||
        !chunkSafe.inputs.includes(item.address.port) ||
        !item.spec.acceptsStream
      )
        continue;
      const { acceptsStream: _, ...spec } = item.spec;
      items[index] = { ...item, spec };
    }
  }
  resolving = true;
  const inUse = new Map<string, Json | Unknown>();
  for (const path of sites.keys()) {
    const outcome = automaticOutcome(path)!;
    inUse.set(path, waiting(outcome) ? UNKNOWN : outcome.value);
  }
  // The empty field an argument waits for is named by its label.
  const labelled = (outcome: AutomaticState): AutomaticState => {
    if (outcome.waitingFor === undefined) return outcome;
    const field = items.find(
      (other): other is ElaboratedInput =>
        other.kind === "input" && other.address.port === outcome.waitingFor,
    );
    return {
      ...outcome,
      waitingFor:
        field?.spec.displayName ?? field?.spec.id ?? outcome.waitingFor,
    };
  };
  const automaticContexts = new Map<Scope, FormulaContext>();
  for (const [index, item] of items.entries()) {
    const fixed =
      item.kind === "input" ? fixedSites.get(item.address.port) : undefined;
    if (fixed !== undefined && item.kind === "input") {
      readingLookups = new Set();
      const automaticIfEmptied = labelled(workOutAutomatic(fixed));
      const dependencies = [...readingLookups].filter(
        (site) => site.call !== automaticIfEmptied.call,
      );
      if (!notFoundUpstream(item.spec, automaticIfEmptied)) {
        items[index] = {
          ...item,
          automaticIfEmptied,
          ...(dependencies.length
            ? { automaticIfEmptiedLookups: dependencies }
            : {}),
        };
      }
      readingLookups = undefined;
      continue;
    }
    const found =
      item.kind === "input" ? outcomes.get(item.address.port) : undefined;
    if (
      found === undefined ||
      item.kind !== "input" ||
      notFoundUpstream(item.spec, found)
    )
      continue;
    const outcome = labelled(found);
    const dependencies = [
      ...(formulaLookups.get(item.address.port) ?? []),
    ].filter((site) => site.call !== outcome.call);
    const scope = sites.get(item.address.port)!.scope;
    let context = automaticContexts.get(scope);
    if (context === undefined)
      automaticContexts.set(scope, (context = contextOf(scope)));
    items[index] = {
      ...item,
      automatic: outcome,
      automaticContext: context,
      ...(dependencies.length
        ? {
            lookupDependencies: [
              ...(item.lookupDependencies ?? []),
              ...dependencies,
            ],
          }
        : {}),
    };
    useLookups(dependencies);
    if (outcome.state === "default") {
      const shown = formatReadOnlyValue(outcome.value);
      diagnostics.push(
        diag(
          "warning",
          "schema",
          "automatic.default",
          `Could not work out ${item.spec.displayName ?? item.spec.id}. Using the default, ${shown}.`,
          {
            ...(options.nodeId !== undefined
              ? {
                  anchor: {
                    port: {
                      node: options.nodeId,
                      port: asPortId(item.address.port),
                    },
                  },
                }
              : {}),
            data: {
              input: item.address.port,
              reason: outcome.reason ?? "unknown",
            },
          },
        ),
      );
    }
  }
  // Whole groups keep their growth declaration; only the selected concrete
  // member sockets take lists at the Repeat's outer face.
  if (schema.source === "subgraph" && node.region?.kind === "repeat") {
    for (const [index, item] of items.entries()) {
      if (
        item.kind !== "input" ||
        !node.region.elementPorts?.includes(item.address.port) ||
        item.origin.kind !== "member"
      )
        continue;
      items[index] = {
        ...item,
        spec: { ...item.spec, type: { kind: "list", element: item.spec.type } },
      };
    }
  }
  const formulaValues: Record<string, ElaboratedFormulaValue> =
    Object.create(null);
  for (const [path, members] of formulaGroups)
    formulaValues[path] = { groupKeys: members };
  for (const [path, fallback] of formulaDefaults) {
    const wired = linked(path);
    const stored = Object.hasOwn(node.values, path);
    const automatic = stored ? undefined : automaticInUse(path);
    const value = chosen.has(path)
      ? chosen.get(path)
      : stored
        ? node.values[path]
        : (automatic ?? fallback);
    const lookups = formulaLookups.get(path);
    formulaValues[path] = {
      ...(value === UNKNOWN ? { unknown: true as const } : { value }),
      ...(wired ? { linked: true as const } : {}),
      ...(!wired && automatic === UNKNOWN ? { pending: true as const } : {}),
      ...(lookups?.size ? { lookups: [...lookups] } : {}),
    };
  }
  const elaborated: ElaboratedInterface = {
    items,
    formulaValues,
    ...(lookupDependencies.size
      ? { lookupDependencies: [...lookupDependencies] }
      : {}),
    ...(Object.keys(rowLookupDependencies).length
      ? { rowLookupDependencies }
      : {}),
    ...(schema.menu === undefined
      ? {}
      : {
          menu: schema.menu.map((button) => ({
            id: button.id,
            label: labelOf(button.label, button.id, topScope),
          })),
        }),
    submissionValues: [],
    ...(statePaths.size > 0 ? { statePaths: [...statePaths] } : {}),
    ...(chunkSafe && covered
      ? {
          chunkSafe: {
            inputs: chunkSafe.inputs.filter((id) =>
              items.some(
                (item) => item.kind === "input" && item.apiName === id,
              ),
            ),
            outputs: chunkSafe.outputs,
          },
        }
      : {}),
    ...(Object.keys(outputMembers).length > 0 ? { outputMembers } : {}),
    ...(Object.keys(mirrorMembers).length > 0 ? { mirrorMembers } : {}),
    ...(Object.keys(countPathConditions).length > 0
      ? { countPathConditions }
      : {}),
    ...(Object.keys(choices).length > 0 ? { choices } : {}),
    ...(Object.keys(unstoredChoices).length > 0 ? { unstoredChoices } : {}),
    ...(Object.keys(unstoredRecordSelections).length > 0
      ? { unstoredRecordSelections }
      : {}),
    ...(Object.keys(unstoredMinimums).length > 0 ? { unstoredMinimums } : {}),
    constructs: [...constructs],
    groups: [...constructs].filter((path) => groupPaths.has(path)),
    ...(suffix ? { titleSuffix: suffix } : {}),
    diagnostics,
  };
  return {
    elaborated,
    chosen,
    early,
    inUse,
    lookups: formulaLookups,
    problems,
    hid,
  };
}

// ---------------------------------------------------------------------------
// Described rows
// ---------------------------------------------------------------------------

export interface DescribedEntry {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly default?: unknown;
  /** Widget fields of the entry's kind, such as options or limits. */
  readonly fields: Readonly<Record<string, unknown>>;
}

const MAX_DESCRIPTION_BYTES = 1048576;

/**
 * The entries of a stored description (`{"entries": [{id, label, kind, ...}]}`),
 * checked as the engine checks them, or the reason it is refused. Nothing
 * stored is no entries.
 */
export function describedEntries(
  row: DescribedSpec,
  value: unknown,
  path: string = row.id,
): readonly DescribedEntry[] | string {
  let entries: readonly unknown[] = [];
  if (value !== undefined) {
    if (typeof value !== "string")
      return `described '${path}': the description is a stored value, not a wire`;
    if (new TextEncoder().encode(value).length > MAX_DESCRIPTION_BYTES)
      return `described '${path}': the description exceeds the byte budget`;
    let document: unknown;
    try {
      document = JSON.parse(value);
    } catch {
      return `described '${path}': the description must be valid JSON`;
    }
    if (
      document === null ||
      typeof document !== "object" ||
      Array.isArray(document)
    )
      return `described '${path}': the description must be an object with entries`;
    const raw = (document as Record<string, unknown>)["entries"];
    if (!Array.isArray(raw) || raw.length > 512)
      return `described '${path}': entries must be a list of at most 512 entries`;
    entries = raw;
  }
  if (entries.length < row.minEntries || entries.length > row.maxEntries) {
    return `described '${path}' has ${entries.length} entries, outside its bounds`;
  }
  const ids = new Set<string>();
  const labels = new Set<string>();
  const result: DescribedEntry[] = [];
  for (const raw of entries) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw))
      return `described '${path}': entries must be objects`;
    const {
      id,
      label,
      kind,
      default: dflt,
      ...fields
    } = raw as Record<string, unknown>;
    if (!isRowId(id))
      return `described '${path}': entry id ${JSON.stringify(id)} is not a row id`;
    if (
      typeof label !== "string" ||
      label.trim() === "" ||
      [...label].length > 256 ||
      label.includes("\0")
    ) {
      return `described '${path}': entry ${id} needs a label`;
    }
    if (ids.has(id) || labels.has(label))
      return `described '${path}': entry ids and labels must be unique`;
    ids.add(id);
    labels.add(label);
    const found =
      typeof kind === "string"
        ? row.kinds.find((candidate) => candidate.id === kind)
        : undefined;
    if (found === undefined)
      return `described '${path}': entry ${id} has unknown kind ${JSON.stringify(kind)}`;
    if (row.fixedIds && id !== found.id)
      return `described '${path}': fixed entry ids equal their kind ids`;
    if (
      found.kind === "output" &&
      (dflt !== undefined || Object.keys(fields).length > 0)
    ) {
      return `described '${path}': output entry ${id} takes no fields`;
    }
    result.push({
      id,
      label,
      kind: found.id,
      ...(dflt !== undefined ? { default: dflt } : {}),
      fields,
    });
  }
  return result;
}
