import { onCleanup, type Accessor } from "solid-js";
import { isInNodeTextEditor, type WidgetEditorState } from "./WidgetEditor.js";

/*
 * The canvas's popups and how each one closes: one entry per popup, with the
 * window listener that carries its rules described by the entry's phase and
 * registration moment. The owner keeps today's order exactly.
 *
 * Stage 2 queue. Each item is an order difference this table keeps; each
 * goes in its own pull request with a browser test, until one pointer
 * listener and one key listener remain:
 *
 * 1. Refused conversion notices against a palette, editor or corner menu
 *    close. Their listener ("overlay") runs after every window listener
 *    added while they were closed, including the canvas's button-box and
 *    conversion-notice memory, so a press that closes one of them still
 *    dismisses refused conversion notices and remembers button boxes.
 * 2. The reader menu stops later listeners. Its press runs first ("mount")
 *    and stops propagation immediately, so the problem box, the button-box
 *    and conversion-notice memory, the window pointer memory and every
 *    other window capture listener miss a press that closes it.
 * 3. Escape reaches the problem box and the controller menu in the bubble
 *    phase. A component that stops Escape, such as an open listbox in the
 *    editor, keeps them open; one that does not, such as a name prompt or
 *    the context menu, closes them with its own popup.
 */

export type PopupId =
  | "readerMenu"
  | "problemBox"
  | "palette"
  | "editor"
  | "cornerMenu"
  | "controllerMenu"
  | "secretEditor"
  | "rowFocus"
  | "askForm"
  | "linkConfirm"
  | "badgePopover"
  | "netPrompt"
  | "groupPrompt"
  | "nodePrompt"
  | "boundaryPrompt"
  | "linkMenu"
  | "contextMenu"
  | "droppedWorkflowChoice";

/** When the window listener carrying a rule is added. */
export type ListenerMoment =
  /** Once, when the canvas mounts. */
  | "mount"
  /**
   * While the palette, the editor or the corner menu is open, added again
   * each time one of them changes, so it runs after every window listener
   * added in the meantime.
   */
  | "overlay"
  /** While its own popup is open. */
  | "own";

/**
 * What an event does to an open popup.
 * - pass: not this popup's; later entries in the listener decide.
 * - keep: this popup's; it stays open and the event goes on to its target.
 * - close: it closes; later entries decide, and the event goes on.
 * - dismiss: it closes and the event stops (default prevented, no later listener).
 * - block: it stays open and the event stops.
 * After keep, and after any outcome of an exclusive entry, later entries are not asked.
 */
export type Outcome = "pass" | "keep" | "close" | "dismiss" | "block";

type PressRule = {
  readonly phase: "capture";
  readonly moment: ListenerMoment;
  /** While open, later entries in the listener are not asked about the press. */
  readonly exclusive?: true;
  /** Closes the popup on a press, when that differs from the entry's close. */
  readonly close?: () => void;
  /** Runs for every press the listener hears, open or not, before any outcome. */
  readonly everyPress?: () => void;
} & (
  | {
      /** Presses here leave it open; a selector is matched against the composed path. */
      readonly inside: string | ((event: PointerEvent) => boolean);
      /** What a press elsewhere does. */
      readonly outside: "close" | "dismiss";
    }
  | {
      /** For a popup whose outcome depends on more than where the press lands. */
      readonly decide: (event: PointerEvent) => Outcome;
    }
);

type KeyRule = {
  readonly phase: "capture" | "bubble";
  readonly moment: ListenerMoment;
  /** While open, later entries in the listener are not asked about Escape. */
  readonly exclusive?: true;
  /** Escape while composing text does nothing. */
  readonly ignoreComposing?: true;
  /**
   * Runs for every key while open, before Escape is looked at. Returns true
   * when it has stopped the key; nothing else in the listener runs then.
   */
  readonly guard?: (event: KeyboardEvent) => boolean;
  /**
   * Places whose own handler takes the first Escape. When the target is in
   * one for any open entry of the listener, nothing in the listener closes.
   */
  readonly defers?: readonly (string | ((event: KeyboardEvent) => boolean))[];
  /** What Escape does. */
  readonly escape: Outcome | ((event: KeyboardEvent) => Outcome);
  /** Closes the popup on Escape, when that differs from the entry's close. */
  readonly close?: () => void;
};

/** Presses that synthesize a click after a consumed pointerdown, which a locked popup blocks too. */
type ActivationRule = {
  readonly phase: "capture";
  readonly moment: ListenerMoment;
  readonly blocks: (event: MouseEvent) => boolean;
};

export interface CanvasPopup {
  readonly open: () => boolean;
  /** Present for the popups an opener or a listener closes. */
  readonly close?: () => void;
  readonly press?: PressRule;
  readonly key?: KeyRule;
  readonly activation?: ActivationRule;
}

/** The order entries are asked in when they share a listener. */
export const POPUP_PRIORITY: readonly PopupId[] = [
  "readerMenu",
  "problemBox",
  "palette",
  "editor",
  "cornerMenu",
  "controllerMenu",
];

/** What each opener closes before its popup opens, in order. Every other pair of popups can be open together. */
export const OPENER_CLOSES = {
  /** The context menu: right click, the toolbox, an editor's menu. */
  contextMenu: ["palette", "editor"],
  /** A badge click, before it opens the problem box or the badge popover; each of those two closes the other. */
  badge: ["palette", "editor", "contextMenu"],
  /** A boundary item's rename prompt. */
  boundaryRename: ["palette", "editor", "contextMenu"],
  /** A link's double-click menu. */
  linkMenu: ["palette", "contextMenu"],
  /** A context-menu item, before it runs; the name prompts and the palette open from here. */
  menuItem: ["contextMenu"],
} as const satisfies Record<string, readonly PopupId[]>;

export type Opener = keyof typeof OPENER_CLOSES;

/** The canvas state the popup rules read. */
export interface CanvasPopupsHost {
  readonly canvas: () => HTMLCanvasElement;
  readonly viewport: Accessor<{ x: number; y: number; scale: number }>;
  readonly refusal: {
    /** A gesture refusal is showing, with or without a reader. */
    readonly reading: () => boolean;
    readonly element: () => HTMLElement | undefined;
    readonly dismiss: (restoreFocus?: boolean) => void;
  };
  readonly readerMenu: { readonly open: () => boolean; readonly close: () => void };
  readonly problemBox: {
    readonly open: () => boolean;
    readonly element: () => HTMLElement | undefined;
    readonly close: () => void;
    /** Forgets which box the last press closed. */
    readonly forgetPress: () => void;
    /** Remembers the open box as closed by this press, so the same press on its tab does not reopen it. */
    readonly rememberPress: () => void;
  };
  readonly palette: { readonly open: () => boolean; readonly close: () => void };
  readonly editor: {
    readonly current: Accessor<WidgetEditorState | undefined>;
    readonly close: () => void;
    /** The open editor's click-away handler, when it has one; false from it keeps the editor open. */
    readonly clickAway: () => (() => unknown) | undefined;
  };
  readonly cornerMenu: {
    readonly open: () => boolean;
    readonly close: () => void;
    readonly controls: () => HTMLElement;
  };
  readonly controllerMenu: { readonly open: () => boolean; readonly close: () => void };
  readonly contextMenu: { readonly open: () => boolean; readonly close: () => void };
  /** The popups that close themselves; the owner only reads whether they are open. */
  readonly selfClosing: Record<
    Exclude<
      PopupId,
      | "readerMenu"
      | "problemBox"
      | "palette"
      | "editor"
      | "cornerMenu"
      | "controllerMenu"
      | "contextMenu"
    >,
    () => boolean
  >;
}

const isInside = (event: Event, selector: string): boolean =>
  event
    .composedPath()
    .some((item) => item instanceof Element && item.matches(selector));

const EDITOR_SURFACES =
  '.widget-editor, .widget-in-row-field, .color-editor, .asset-editor, .dinkster-select-list, .dinkster-canvas-side-representation-list, .suggestion-surface, .modal-surface[data-modal^="widget-"]';
const AUDIO_SLIDER = ".node-media-overlay .product-slider";

// An editor can refuse host dismissal while an effect is in flight (an
// asset upload batch must not keep uploading into a closed overlay). The
// listeners run in window capture, BEFORE any editor-local guard, so the
// block must be consulted here; the editor advertises it with a data
// attribute on its dialog body.
const dismissBlocked = (): boolean =>
  document.querySelector(".widget-editor[data-dismiss-blocked]") !== null;

const stop = (event: Event): void => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

/**
 * Canvas overlays cannot rely on focus-scoped handlers: focus may move to a
 * rail control or elsewhere. The window listeners here supply dismissal to
 * the overlays that need it; ordinary widget popovers close without
 * consuming the same pointerdown, while modal or locked surfaces keep
 * interception.
 */
export function createCanvasPopups(host: CanvasPopupsHost) {
  const editorOpen = (): boolean => host.editor.current() !== undefined;
  const entries: Record<PopupId, CanvasPopup> = {
    readerMenu: {
      open: host.refusal.reading,
      close: host.readerMenu.close,
      press: {
        phase: "capture",
        moment: "mount",
        decide: (event) => {
          if (host.refusal.element()?.contains(event.target as Node))
            return "pass";
          if (!host.readerMenu.open()) return "close";
          return (event.target as Element)?.closest?.(".context-menu-cascade")
            ? "pass"
            : "dismiss";
        },
        close: () => {
          if (host.readerMenu.open()) host.readerMenu.close();
          else host.refusal.dismiss();
        },
      },
      key: {
        phase: "capture",
        moment: "mount",
        escape: "dismiss",
        close: () => {
          if (host.readerMenu.open()) host.readerMenu.close();
          else host.refusal.dismiss(true);
        },
      },
    },
    problemBox: {
      open: host.problemBox.open,
      close: host.problemBox.close,
      press: {
        phase: "capture",
        moment: "mount",
        everyPress: host.problemBox.forgetPress,
        decide: (event) => {
          if (host.problemBox.element()?.contains(event.target as Node | null))
            return "pass";
          host.problemBox.rememberPress();
          return "close";
        },
      },
      key: { phase: "bubble", moment: "mount", escape: "close" },
    },
    palette: {
      open: host.palette.open,
      close: host.palette.close,
      press: {
        phase: "capture",
        moment: "overlay",
        exclusive: true,
        inside: ".node-palette",
        outside: "dismiss",
      },
      key: {
        phase: "capture",
        moment: "overlay",
        exclusive: true,
        ignoreComposing: true,
        // A shared menu, such as a type menu, owns the first Escape and restores its trigger focus.
        defers: [".dinkster-menu-popover"],
        escape: "dismiss",
      },
    },
    editor: {
      open: editorOpen,
      close: host.editor.close,
      press: {
        phase: "capture",
        moment: "overlay",
        exclusive: true,
        decide: (event) => {
          const active = host.editor.current()!;
          if (
            active.target.kind === "input" &&
            active.target.repeatPin !== undefined &&
            !dismissBlocked()
          ) {
            const viewport = host.viewport();
            const canvas = host.canvas().getBoundingClientRect();
            const x =
              (event.clientX - canvas.left - viewport.x) / viewport.scale;
            const y = (event.clientY - canvas.top - viewport.y) / viewport.scale;
            if (
              x >= active.rect.x &&
              x <= active.rect.x + active.rect.width &&
              y >= active.rect.y &&
              y <= active.rect.y + active.rect.height
            )
              return "dismiss";
          }
          const onNumberName = isInside(
            event,
            '.widget-in-row-field:is([data-editor-mode="INT"], [data-editor-mode="FLOAT"]) .dinkster-canvas-field-label',
          );
          const insideEditor =
            !onNumberName && isInside(event, EDITOR_SURFACES);
          // A dismiss-blocked editor is modal: an outside press must neither
          // dismiss it NOR activate anything underneath (a second widget
          // would replace the editor mid-upload; a lens switch would rebuild
          // the scene and close it). Editor-internal presses stay usable.
          if (!insideEditor && dismissBlocked()) return "block";
          if (insideEditor || isInside(event, AUDIO_SLIDER)) return "keep";
          if (isInNodeTextEditor(active)) {
            // Canvas itself is not a sequential focus target, so an outside
            // press does not reliably move focus. Blur explicitly: the in-node
            // textarea commits, then this same press continues to
            // pan/select/activate its target.
            const field = document.querySelector<HTMLTextAreaElement>(
              '[data-editor-surface="in-node"] textarea',
            );
            if (field !== null && field === document.activeElement)
              field.blur();
            return "keep";
          }
          // Non-modal popovers are pointer-transparent outside their card.
          // Commit a valid changed field and tear down synchronously in
          // capture, then let this exact pointerdown continue to its canvas
          // or control target: click, pan, and selection are not a two-gesture
          // interaction.
          const clickAway = host.editor.clickAway();
          if (clickAway === undefined) return "close";
          return clickAway() === false ? "block" : "keep";
        },
      },
      key: {
        phase: "capture",
        moment: "overlay",
        exclusive: true,
        ignoreComposing: true,
        // Modal-lock keyboard firewall: while an editor refuses dismissal,
        // keys whose event path is OUTSIDE it must never reach application
        // shortcuts - an outside-focused Delete/undo/lens toggle changes the
        // document or scene and closes the blocked mount from behind. Keys
        // inside the editor stay usable (its own fields and controls).
        guard: (event) => {
          if (!dismissBlocked() || isInside(event, EDITOR_SURFACES))
            return false;
          stop(event);
          // Consuming Tab alone would strand a keyboard-only user: disabling
          // the file input when a batch starts can drop focus to the body,
          // and the recovery control (Cancel) lives inside the dialog. Pull
          // focus back into the blocked editor instead of eating the key.
          if (event.key === "Tab") {
            document
              .querySelector(".widget-editor[data-dismiss-blocked]")
              ?.querySelector<HTMLElement>(
                'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
              )
              ?.focus();
          }
          return true;
        },
        defers: [
          // An expanded product listbox owns the first Escape. Its trigger keeps
          // DOM focus, so the capture-phase host must defer to the target handler.
          '.product-select[aria-expanded="true"]',
          ".dinkster-canvas-side-representation-list",
          '[data-editor-surface="choice-options"]',
          // So does the open mount list in a save target's box: it closes before the box.
          '.dinkster-canvas-target-choice[aria-expanded="true"]',
          ".dinkster-menu-popover",
          // A suggestion surface is part of the live text editor, not a
          // request to close that editor. Let its target handler close only the
          // surface; the ordinary host-owned editor Escape path resumes once the
          // surface is gone.
          (event) =>
            document.querySelector(".suggestion-surface") !== null &&
            isInside(event, ".widget-editor, .widget-in-row-field"),
        ],
        escape: () => {
          // Let an unblocked native widget dialog own Escape so the browser
          // runs its cancel/close lifecycle and restores the real opener.
          if (
            document.querySelector('.modal-surface[data-modal^="widget-"]') &&
            !dismissBlocked()
          )
            return "keep";
          // Consume Escape but refuse the close while the editor is blocked:
          // the overlay owns the key either way (nothing behind it should see
          // an Escape aimed at a visibly open editor).
          return dismissBlocked() ? "block" : "dismiss";
        },
        close: () => {
          host.editor.close();
          queueMicrotask(() => host.canvas().focus());
        },
      },
      // Consuming pointerdown does not stop the browser's synthesized click,
      // so DOM controls (lens switcher, toolbar buttons) would still activate
      // through the lock - suppress those too while an editor is blocked.
      activation: {
        phase: "capture",
        moment: "overlay",
        blocks: (event) =>
          dismissBlocked() && !isInside(event, EDITOR_SURFACES),
      },
    },
    cornerMenu: {
      open: host.cornerMenu.open,
      close: host.cornerMenu.close,
      press: {
        phase: "capture",
        moment: "overlay",
        exclusive: true,
        // The bar stays inside, so its click can toggle the open menu.
        inside: (event) =>
          event
            .composedPath()
            .some(
              (item) =>
                item instanceof Element &&
                host.cornerMenu.controls().contains(item) &&
                item.matches(
                  ".minimap-menu, .canvas-zoom-menu, .canvas-corner-bar",
                ),
            ),
        outside: "dismiss",
      },
      key: {
        phase: "capture",
        moment: "overlay",
        exclusive: true,
        ignoreComposing: true,
        escape: "dismiss",
      },
    },
    controllerMenu: {
      open: host.controllerMenu.open,
      close: host.controllerMenu.close,
      key: { phase: "bubble", moment: "own", escape: "close" },
    },
    contextMenu: { open: host.contextMenu.open, close: host.contextMenu.close },
    secretEditor: { open: host.selfClosing.secretEditor },
    rowFocus: { open: host.selfClosing.rowFocus },
    askForm: { open: host.selfClosing.askForm },
    linkConfirm: { open: host.selfClosing.linkConfirm },
    badgePopover: { open: host.selfClosing.badgePopover },
    netPrompt: { open: host.selfClosing.netPrompt },
    groupPrompt: { open: host.selfClosing.groupPrompt },
    nodePrompt: { open: host.selfClosing.nodePrompt },
    boundaryPrompt: { open: host.selfClosing.boundaryPrompt },
    linkMenu: { open: host.selfClosing.linkMenu },
    droppedWorkflowChoice: { open: host.selfClosing.droppedWorkflowChoice },
  };

  const ordered = POPUP_PRIORITY.map((id) => entries[id]);

  const closeWith = (entry: CanvasPopup, rule: { close?: () => void }) =>
    (rule.close ?? entry.close)?.();

  const onPress =
    (listening: readonly CanvasPopup[]) =>
    (event: PointerEvent): void => {
      for (const entry of listening) {
        const rule = entry.press!;
        rule.everyPress?.();
        if (!entry.open()) continue;
        const outcome =
          "decide" in rule
            ? rule.decide(event)
            : (
                  typeof rule.inside === "string"
                    ? isInside(event, rule.inside)
                    : rule.inside(event)
                )
              ? "pass"
              : rule.outside;
        if (outcome === "dismiss" || outcome === "block") stop(event);
        if (outcome === "dismiss" || outcome === "close")
          closeWith(entry, rule);
        if (
          outcome === "dismiss" ||
          outcome === "block" ||
          outcome === "keep" ||
          rule.exclusive
        )
          return;
      }
    };

  const onKey =
    (listening: readonly CanvasPopup[]) =>
    (event: KeyboardEvent): void => {
      const open = listening.filter((entry) => entry.open());
      for (const entry of open)
        if (entry.key!.guard?.(event) === true) return;
      if (event.key !== "Escape") return;
      if (
        event.isComposing &&
        open.some((entry) => entry.key!.ignoreComposing)
      )
        return;
      if (
        open.some((entry) =>
          entry.key!.defers?.some((place) =>
            typeof place === "string"
              ? isInside(event, place)
              : place(event),
          ),
        )
      )
        return;
      for (const entry of open) {
        const rule = entry.key!;
        const outcome =
          typeof rule.escape === "string" ? rule.escape : rule.escape(event);
        if (outcome === "dismiss" || outcome === "block") stop(event);
        if (outcome === "dismiss" || outcome === "close")
          closeWith(entry, rule);
        if (
          outcome === "dismiss" ||
          outcome === "block" ||
          outcome === "keep" ||
          rule.exclusive
        )
          return;
      }
    };

  const onActivation =
    (listening: readonly CanvasPopup[]) =>
    (event: MouseEvent): void => {
      for (const entry of listening)
        if (entry.open() && entry.activation!.blocks(event)) {
          stop(event);
          return;
        }
    };

  return {
    entries,
    /** Closes what an opener declares, in order, whether or not each is open. */
    opening(opener: Opener): void {
      for (const id of OPENER_CLOSES[opener]) entries[id].close!();
    },
    /**
     * Adds the window listeners of one moment. CanvasHost calls it where that
     * moment's listeners have always been added: in an onMount for "mount",
     * and in an effect for "overlay" and "own", where reading which popups
     * are open makes the effect add the listeners again when they change.
     */
    listen(moment: ListenerMoment): void {
      const pick = <K extends "press" | "key" | "activation">(
        kind: K,
        phase: "capture" | "bubble",
      ) =>
        ordered.filter(
          (entry) =>
            entry[kind]?.moment === moment && entry[kind]?.phase === phase,
        );
      if (moment !== "mount") {
        const holders = ordered.filter(
          (entry) =>
            entry.press?.moment === moment ||
            entry.key?.moment === moment ||
            entry.activation?.moment === moment,
        );
        // Read every one, so the effect follows each of them.
        const anyOpen = holders.map((entry) => entry.open()).some(Boolean);
        if (!anyOpen) return;
      }
      const added: [string, EventListener, boolean][] = [];
      const add = (type: string, listener: EventListener, capture: boolean) => {
        window.addEventListener(type, listener, capture);
        added.push([type, listener, capture]);
      };
      for (const phase of ["capture", "bubble"] as const) {
        const presses = pick("press", phase);
        if (presses.length > 0)
          add("pointerdown", onPress(presses) as EventListener, phase === "capture");
        const activations = pick("activation", phase);
        if (activations.length > 0)
          for (const type of ["click", "auxclick", "dblclick", "contextmenu"])
            add(type, onActivation(activations) as EventListener, phase === "capture");
        const keys = pick("key", phase);
        if (keys.length > 0)
          add("keydown", onKey(keys) as EventListener, phase === "capture");
      }
      onCleanup(() => {
        for (const [type, listener, capture] of added)
          window.removeEventListener(type, listener, capture);
      });
    },
  };
}
