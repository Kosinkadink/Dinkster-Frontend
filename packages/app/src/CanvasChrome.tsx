import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js";
import type { CommandOutcome } from "@dinkster/core";
import { SUBGRAPH_ICON } from "@dinkster/canvas";
import { Icon as LucideBaseIcon, type IconNode } from "lucide-solid";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Ellipsis from "lucide-solid/icons/ellipsis";
import type { LucideIcon } from "lucide-solid";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-solid";
import AppWindow from "lucide-solid/icons/app-window";
import Bookmark from "lucide-solid/icons/bookmark";
import Check from "lucide-solid/icons/check";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Focus from "lucide-solid/icons/focus";
import Frame from "lucide-solid/icons/frame";
import Layers from "lucide-solid/icons/layers";
import MapIcon from "lucide-solid/icons/map";
import MessageCircleWarning from "lucide-solid/icons/message-circle-warning";
import Palette from "lucide-solid/icons/palette";
import Route from "lucide-solid/icons/route";
import Spline from "lucide-solid/icons/spline";
import Workflow from "lucide-solid/icons/workflow";
import { APP_EDITOR_KIND, GRAPH_EDITOR_KIND } from "./editors.js";
import { Icon } from "./Icon.js";
import { useAppMessage } from "./locale.js";
import { ProductButton, ProductTextInput } from "./ProductControls.js";
import {
  CanvasClosedRow,
  ProductMenu,
  ProductShortcut,
  ProductScrollbar,
} from "@dinkster/ui";
import { ProductNotice } from "./ProductForm.js";
import { failureMessage } from "./request-failure.js";

const Subgraph: LucideIcon = (props) => (
  <LucideBaseIcon {...props} iconNode={SUBGRAPH_ICON as IconNode} />
);

/** One path block beside the view controls, with a second row only as needed. */
export function CanvasGraphPath(props: {
  readonly levels: readonly string[];
  readonly onNavigate: (depth: number) => void;
}) {
  let path!: HTMLElement;
  const [hiddenLevels, setHiddenLevels] = createSignal<readonly number[]>([]);
  onMount(() => {
    const stage = path.closest<HTMLElement>(".canvas-stage")!;
    const toolbar = stage.querySelector<HTMLElement>(".canvas-stage-toolbar")!;
    let disposed = false;
    const place = (): void => {
      if (disposed) return;
      const area = stage.getBoundingClientRect();
      const view = toolbar.querySelector<HTMLElement>(".canvas-view-controls")!;
      const controls = [...toolbar.children]
        .filter((child) => child !== view)
        .map((child) => child.getBoundingClientRect())
        .filter((box) => box.width > 0);
      const gap = Number.parseFloat(getComputedStyle(toolbar).columnGap);
      const left = view.getBoundingClientRect().right - area.left + gap;
      const right = Math.min(
        area.width - toolbar.offsetLeft,
        ...controls
          .filter((box) => box.top === view.getBoundingClientRect().top)
          .map((box) => box.left - area.left - gap),
      );
      const available = Math.max(0, right - left);
      path.style.maxWidth = "none";
      const levels = [...path.querySelectorAll<HTMLElement>(".crumb-level")];
      const overflow = path.querySelector<HTMLElement>(".crumb-overflow")!;
      const hidden = new Set<number>();
      const updateHidden = (): void => {
        levels.forEach((level, index) => {
          level.style.display = hidden.has(index) ? "none" : "";
        });
        overflow.style.display = hidden.size > 0 ? "flex" : "none";
        path.dataset["rootHidden"] = String(hidden.has(0));
      };
      for (const level of levels)
        level.querySelector<HTMLElement>(".crumb-name")!.style.maxWidth =
          "none";
      updateHidden();
      if (props.levels.length > 3 && path.offsetWidth > available) {
        for (let index = 1; index < levels.length - 2; index++)
          hidden.add(index);
        updateHidden();
      }
      const below = path.offsetWidth > available;
      const limit = Math.max(
        0,
        below ? area.width - 2 * toolbar.offsetLeft : available,
      );
      const previous = levels.length - 2;
      for (const index of [...new Set([previous, 0])]) {
        if (path.offsetWidth <= limit) break;
        const name = levels[index]!.querySelector<HTMLElement>(".crumb-name")!;
        const letters = Array.from(props.levels[index]!);
        const sample = name.cloneNode(false) as HTMLElement;
        sample.textContent = letters.slice(0, 3).join("");
        sample.style.cssText =
          "position:absolute;visibility:hidden;max-width:none;width:max-content";
        name.parentElement!.append(sample);
        const prefixWidth = sample.getBoundingClientRect().width;
        // CSS text-overflow does not kern the prefix and ellipsis together.
        sample.textContent = letters.length > 3 ? "\u2026" : "";
        const minimum = Math.ceil(
          prefixWidth + sample.getBoundingClientRect().width,
        );
        sample.remove();
        name.style.maxWidth = `${Math.max(minimum, name.scrollWidth - (path.offsetWidth - limit))}px`;
      }
      for (const index of [...new Set([0, previous])]) {
        if (path.offsetWidth <= limit) break;
        hidden.add(index);
        updateHidden();
      }
      const nextHidden = [...hidden].sort((a, b) => a - b);
      if (nextHidden.join(",") !== hiddenLevels().join(","))
        setHiddenLevels(nextHidden);
      path.dataset["collapsed"] = String(hidden.size > 0);
      path.dataset["row"] = below ? "below" : "top";
      path.style.left = `${below ? toolbar.offsetLeft : left}px`;
      path.style.top = `${below ? toolbar.offsetTop + toolbar.offsetHeight + gap : toolbar.offsetTop}px`;
      path.style.maxWidth = `${limit}px`;
      levels.forEach((level, index) => {
        const name = level.querySelector<HTMLElement>(".crumb-name")!;
        if (!hidden.has(index) && name.scrollWidth > name.clientWidth)
          name.parentElement!.dataset["tooltipLabel"] = props.levels[index]!;
        else delete name.parentElement!.dataset["tooltipLabel"];
      });
      stage.style.setProperty(
        "--canvas-breadcrumb-height",
        below ? `${path.offsetHeight}px` : "0px",
      );
      stage.style.setProperty(
        "--canvas-breadcrumb-gap",
        below ? `${gap}px` : "0px",
      );
      stage.dispatchEvent(new Event("canvas-chrome-layout"));
    };
    const observer = new ResizeObserver(place);
    for (const element of [stage, toolbar, path, ...toolbar.children])
      observer.observe(element);
    const mutation = new MutationObserver(() => {
      for (const child of toolbar.children) observer.observe(child);
      place();
    });
    mutation.observe(toolbar, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    createEffect(() => {
      props.levels;
      queueMicrotask(place);
    });
    document.fonts.addEventListener("loadingdone", place);
    void document.fonts.ready.then(place);
    place();
    onCleanup(() => {
      disposed = true;
      observer.disconnect();
      mutation.disconnect();
      document.fonts.removeEventListener("loadingdone", place);
      stage.style.removeProperty("--canvas-breadcrumb-height");
      stage.style.removeProperty("--canvas-breadcrumb-gap");
      queueMicrotask(() =>
        stage.dispatchEvent(new Event("canvas-chrome-layout")),
      );
    });
  });
  return (
    <nav
      ref={path}
      class="canvas-view-controls breadcrumb"
      data-testid="graph-breadcrumb"
    >
      <For each={props.levels}>
        {(name, index) => (
          <>
            <Show when={index() === 1}>
              <span class="crumb-overflow">
                <Icon icon={ChevronRight} />
                <ProductMenu
                  label="..."
                  title=""
                  icon={Ellipsis}
                  iconOnly
                  fill="quiet"
                  items={hiddenLevels()
                    .filter((index) => index < props.levels.length - 1)
                    .map((index) => ({
                      label: props.levels[index]!,
                      icon: index === 0 ? Workflow : Subgraph,
                      onSelect: () => props.onNavigate(index + 1),
                    }))}
                />
              </span>
            </Show>
            <span
              class="crumb-level"
              data-current={
                index() === props.levels.length - 1 ? "" : undefined
              }
            >
              <Show when={index() > 0}>
                <Icon icon={ChevronRight} />
              </Show>
              <Show
                when={index() < props.levels.length - 1}
                fallback={
                  <span
                    class="canvas-chrome-button crumb"
                    aria-current="location"
                  >
                    <Icon icon={index() === 0 ? Workflow : Subgraph} />
                    <span class="crumb-name">{name}</span>
                  </span>
                }
              >
                <ProductButton
                  variant="ghost"
                  class="canvas-chrome-button crumb"
                  onClick={() => props.onNavigate(index() + 1)}
                >
                  <Icon icon={index() === 0 ? Workflow : Subgraph} />
                  <span class="crumb-name">{name}</span>
                </ProductButton>
              </Show>
            </span>
          </>
        )}
      </For>
    </nav>
  );
}

/**
 * The view and lens bar at the top left of the canvas: the view button
 * shows the active view's icon and opens the view menu; the lens button
 * names the lens that is on, followed by its count when it has one.
 */
export function CanvasViewControls(props: {
  readonly drilled: boolean;
  readonly disabled: boolean;
  readonly activeView: string;
  readonly appViewEnabled: boolean;
  readonly activeLens: { readonly id: string; readonly label: string };
  /** A number the lens button shows after the lens's name, such as how many App inputs are chosen. */
  readonly activeLensCount?: number | undefined;
  readonly lenses: readonly {
    readonly id: string;
    readonly label: string;
    readonly icon: LucideIcon;
    readonly shortcut?: string | undefined;
  }[];
  readonly viewMenuOpen: boolean;
  readonly lensMenuOpen: boolean;
  readonly onToggleViewMenu: () => void;
  readonly onToggleLensMenu: () => void;
  readonly onSelectView: (kind: string) => void;
  readonly onSelectLens: (id: string) => void;
}) {
  const message = useAppMessage();
  const appActive = () => props.activeView === APP_EDITOR_KIND;
  const viewLabel = () =>
    message(`canvas.viewControls.active.${appActive() ? "app" : "graph"}`);
  let controls!: HTMLDivElement;
  createEffect(() => {
    if (!props.viewMenuOpen && !props.lensMenuOpen) return;
    const menu = controls.querySelector<HTMLElement>(".lens-menu");
    const stage = controls.closest<HTMLElement>(".canvas-stage");
    if (!menu || !stage) return;
    const anchor = menu.parentElement!;
    const offset = Number.parseFloat(getComputedStyle(menu).left);
    const place = (): void => {
      const bounds = stage.getBoundingClientRect();
      const origin = anchor.getBoundingClientRect().left;
      const width = menu.getBoundingClientRect().width;
      const left = Math.max(
        bounds.left,
        Math.min(origin + offset, bounds.right - width),
      );
      menu.style.left = `${left - origin}px`;
    };
    const observer = new ResizeObserver(place);
    for (const element of [stage, controls, menu]) observer.observe(element);
    place();
    onCleanup(() => {
      observer.disconnect();
      menu.style.removeProperty("left");
    });
  });
  return (
    <div ref={controls} class="canvas-view-controls">
      <Show when={!props.disabled}>
        <div class="canvas-view-control">
          <ProductButton
            variant="ghost"
            type="button"
            class="canvas-chrome-button canvas-view-button"
            data-testid="views-switcher"
            data-tooltip-label={
              props.viewMenuOpen
                ? undefined
                : message("canvas.viewControls.view.tooltip")
            }
            aria-label={message("canvas.viewControls.view.label", {
              view: viewLabel(),
            })}
            aria-haspopup="menu"
            aria-expanded={props.viewMenuOpen}
            onClick={props.onToggleViewMenu}
          >
            <Icon icon={appActive() ? AppWindow : Workflow} />
          </ProductButton>
          <Show when={props.viewMenuOpen}>
            <div
              class="lens-menu lens-choice-menu"
              role="menu"
              data-testid="view-menu"
            >
              <div class="lens-menu-heading">
                {message("canvas.viewControls.heading.views")}
              </div>
              <ProductButton
                variant="ghost"
                role="menuitemradio"
                aria-checked={props.activeView === GRAPH_EDITOR_KIND}
                onClick={() => props.onSelectView(GRAPH_EDITOR_KIND)}
              >
                <strong>{message("canvas.viewControls.active.graph")}</strong>
                <span class="menu-check" aria-hidden="true">
                  <Show when={props.activeView === GRAPH_EDITOR_KIND}>
                    <Check class="dinkster-canvas-list-check" />
                  </Show>
                </span>
              </ProductButton>
              <Show when={props.appViewEnabled}>
                <ProductButton
                  variant="ghost"
                  role="menuitemradio"
                  aria-checked={appActive()}
                  onClick={() => props.onSelectView(APP_EDITOR_KIND)}
                >
                  <strong>{message("canvas.viewControls.view.app")}</strong>
                  <span class="menu-check" aria-hidden="true">
                    <Show when={appActive()}>
                      <Check class="dinkster-canvas-list-check" />
                    </Show>
                  </span>
                </ProductButton>
              </Show>
            </div>
          </Show>
        </div>
        <span class="canvas-chrome-divider" aria-hidden="true" />
      </Show>
      <div class="canvas-view-control">
        <ProductButton
          variant="ghost"
          type="button"
          class="canvas-chrome-button canvas-lens-button"
          data-testid="lens-switcher"
          data-lens-on={props.activeLens.id === "standard" ? undefined : "true"}
          data-tooltip-label={
            props.lensMenuOpen
              ? undefined
              : message("canvas.viewControls.lens.tooltip")
          }
          aria-label={message("canvas.viewControls.lens.label", {
            lens: props.activeLens.label,
          })}
          aria-haspopup="menu"
          aria-expanded={props.lensMenuOpen}
          onClick={props.onToggleLensMenu}
        >
          <Icon icon={Layers} />
          <span>{props.activeLens.label}</span>
          <Show when={props.activeLensCount !== undefined}>
            <span class="canvas-lens-count">{props.activeLensCount}</span>
          </Show>
          <Icon icon={ChevronDown} />
        </ProductButton>
        <Show when={props.lensMenuOpen}>
          <div class="lens-menu lens-choice-menu" role="menu">
            <div class="lens-menu-heading">
              {message("canvas.viewControls.heading.lenses")}
            </div>
            <For each={props.lenses}>
              {(lens) => (
                <ProductButton
                  icon={lens.icon}
                  variant="ghost"
                  role="menuitemradio"
                  aria-checked={props.activeLens.id === lens.id}
                  onClick={() => props.onSelectLens(lens.id)}
                >
                  <span>{lens.label}</span>
                  <Show when={lens.shortcut}>
                    {(keys) => (
                      <span class="menu-shortcut">
                        <ProductShortcut keys={keys()} />
                      </span>
                    )}
                  </Show>
                  <span class="menu-check" aria-hidden="true">
                    <Show when={props.activeLens.id === lens.id}>
                      <Check class="dinkster-canvas-list-check" />
                    </Show>
                  </span>
                </ProductButton>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}

export type CanvasCornerMenu = "minimap" | "zoom";

/** The minimap settings switches, in menu order, by `canvas.minimap.<id>` setting. */
export const MINIMAP_SWITCHES: readonly {
  readonly id: string;
  readonly icon: LucideIcon;
}[] = [
  { id: "nodes", icon: Palette },
  { id: "noodles", icon: Route },
  { id: "groups", icon: Frame },
  { id: "errors", icon: MessageCircleWarning },
];

/**
 * The minimap and the bar under it, right-justified in the canvas corner.
 * The bar is as wide as its buttons: the minimap switch with its settings
 * arrow, named wires, Fit to view, and the zoom percentage, which opens the zoom menu.
 * Both menus open straight above the bar, over the minimap, which dims
 * while one is open.
 */
export function CanvasCornerControls(props: {
  readonly size: string;
  readonly minimapEnabled?: boolean;
  readonly minimapVisible: boolean;
  readonly namedWires?:
    | {
        readonly shown: boolean;
        readonly disabled: boolean;
        readonly scope: unknown;
        readonly onToggle: () =>
          | CommandOutcome
          | Promise<CommandOutcome | undefined>
          | undefined;
      }
    | undefined;
  /** `canvas.minimap.<id>` switch values, including `bookmarks`. */
  readonly settings: Readonly<Record<string, boolean>>;
  /** The view's scale: 1 is 100%. */
  readonly zoom: number;
  readonly menu: CanvasCornerMenu | undefined;
  /** Height cap (CSS px) that keeps an open menu inside the stage. */
  readonly menuMaxHeight?: number | undefined;
  /** The keys bound to Zoom in and Zoom out, shown beside them. */
  readonly shortcuts?: {
    readonly zoomIn?: string | undefined;
    readonly zoomOut?: string | undefined;
  };
  readonly ref?: (element: HTMLDivElement) => void;
  readonly minimapRef?: (element: HTMLCanvasElement) => void;
  readonly children?: JSX.Element;
  readonly onToggleMinimap: () => void;
  readonly onToggleSetting: (id: string) => void;
  readonly onOpenMenu: (menu: CanvasCornerMenu) => void;
  readonly onCloseMenu: () => void;
  readonly onFit: () => void;
  readonly onZoomBy: (factor: number) => void;
  readonly onZoomTo: (scale: number) => void;
}) {
  const message = useAppMessage();
  const [pending, setPending] = createSignal(false);
  const [refusal, setRefusal] = createSignal<string>();
  let generation = 0;
  onCleanup(() => {
    generation++;
  });
  const wireScope = createMemo(() => props.namedWires?.scope);
  createEffect(() => {
    wireScope();
    generation++;
    setPending(false);
    setRefusal(undefined);
  });
  const toggleNamedWires = async (): Promise<void> => {
    const wires = props.namedWires;
    if (wires === undefined || wires.disabled || pending()) return;
    const owner = generation;
    setPending(true);
    setRefusal(undefined);
    try {
      const outcome = await wires.onToggle();
      if (owner !== generation) return;
      if (outcome !== undefined && !outcome.ok)
        setRefusal(
          outcome.diagnostics[0]?.message ??
            message("widgetEditor.commitRefused"),
        );
    } catch (error) {
      if (owner === generation)
        setRefusal(failureMessage(error));
    } finally {
      if (owner === generation) setPending(false);
    }
  };
  let settingsTrigger: HTMLButtonElement | undefined;
  let zoomTrigger: HTMLButtonElement | undefined;
  let menuElement: HTMLDivElement | undefined;
  let controls!: HTMLDivElement;
  let minimap!: HTMLCanvasElement;
  const [minimapFits, setMinimapFits] = createSignal(true);
  createEffect(() => {
    props.size;
    if (props.minimapEnabled === false) return;
    const stage = controls.closest<HTMLElement>(".canvas-stage");
    if (!stage) return;
    const toolbar = stage.querySelector(".canvas-stage-toolbar");
    const bar = controls.querySelector(".canvas-corner-bar")!;
    const measure = (): void => {
      const gap = Number.parseFloat(getComputedStyle(controls).rowGap);
      // The CSS height remains available while the map is hidden. Measuring
      // its rectangle instead would make hiding and showing oscillate.
      const height = Number.parseFloat(getComputedStyle(minimap).height);
      const top =
        toolbar?.getBoundingClientRect().bottom ??
        stage.getBoundingClientRect().top;
      setMinimapFits(
        bar.getBoundingClientRect().top - gap - height >= top + gap,
      );
    };
    const observer = new ResizeObserver(measure);
    for (const element of [stage, toolbar, bar, minimap]) {
      if (element) observer.observe(element);
    }
    measure();
    onCleanup(() => observer.disconnect());
  });
  const percent = () => Math.round(props.zoom * 100);
  const [typed, setTyped] = createSignal(String(percent()));
  const [typing, setTyping] = createSignal(false);
  // Opening a menu puts the keyboard in it (on the zoom menu, its number);
  // closing returns it to the button that opened it.
  createEffect(
    on(
      () => props.menu,
      (menu, previous) => {
        setTyping(false);
        if (menu !== undefined) {
          queueMicrotask(() => {
            const first =
              menuElement?.querySelector<HTMLElement>(
                ".dinkster-canvas-closed-row-open",
              ) ?? menuElement?.querySelector<HTMLElement>("button");
            first?.focus();
          });
        } else if (previous !== undefined) {
          queueMicrotask(() =>
            (previous === "zoom" ? zoomTrigger : settingsTrigger)?.focus(),
          );
        }
      },
      { defer: true },
    ),
  );
  // Pressing the number lays a field over it, holding the number selected;
  // a typed digit starts the field with that digit.
  const startTyping = (first?: string): void => {
    setTyped(first ?? String(percent()));
    setTyping(true);
    queueMicrotask(() => {
      const field = menuElement?.querySelector<HTMLInputElement>("input");
      field?.focus();
      if (first === undefined) field?.select();
    });
  };
  const applyTyped = (): void => {
    const value = Number.parseFloat(typed().replace("%", "").trim());
    if (Number.isFinite(value) && value > 0) props.onZoomTo(value / 100);
    props.onCloseMenu();
  };
  createEffect(() => {
    props.menu;
    if (menuElement)
      menuElement.style.maxHeight =
        props.menuMaxHeight === undefined ? "" : `${props.menuMaxHeight}px`;
  });
  return (
    <div
      ref={(element) => {
        controls = element;
        props.ref?.(element);
      }}
      class="canvas-corner-controls"
      data-minimap-size={props.size}
      data-menu-open={props.menu === undefined ? undefined : "true"}
    >
      {props.children}
      <Show when={refusal()}>
        {(text) => (
          <ProductNotice tone="error" testId="net-display-error">
            {text()}
          </ProductNotice>
        )}
      </Show>
      <Show when={props.minimapEnabled !== false}>
        <canvas
          ref={(element) => {
            minimap = element;
            props.minimapRef?.(element);
          }}
          class="minimap"
          classList={{ hidden: !props.minimapVisible || !minimapFits() }}
          data-testid="minimap"
          data-node-colors={props.settings["nodes"]}
          data-links={props.settings["noodles"]}
          data-groups={props.settings["groups"]}
          data-errors={props.settings["errors"]}
          data-bookmarks={props.settings["bookmarks"]}
        />
      </Show>
      <div class="canvas-corner-anchor">
        <div
          class="canvas-corner-bar"
          role="group"
          aria-label={message("canvas.corner.label")}
        >
          <Show when={props.minimapEnabled !== false}>
            <span
              class="canvas-corner-split"
              data-open={props.menu === "minimap" ? "true" : undefined}
            >
              <ProductButton
                variant="ghost"
                type="button"
                class="canvas-chrome-button"
                data-testid="minimap-toggle"
                data-tooltip-label={message(
                  props.minimapVisible
                    ? "canvas.corner.hideMinimap"
                    : "canvas.corner.showMinimap",
                )}
                aria-label={message(
                  props.minimapVisible
                    ? "canvas.corner.hideMinimap"
                    : "canvas.corner.showMinimap",
                )}
                aria-pressed={props.minimapVisible}
                onClick={props.onToggleMinimap}
              >
                <Icon icon={MapIcon} />
              </ProductButton>
              <ProductButton
                variant="ghost"
                type="button"
                class="canvas-chrome-button canvas-corner-more"
                data-testid="minimap-settings"
                ref={settingsTrigger}
                data-tooltip-label={
                  props.menu === "minimap"
                    ? undefined
                    : message("canvas.corner.minimapSettings")
                }
                aria-label={message("canvas.corner.minimapSettings")}
                aria-expanded={props.menu === "minimap"}
                onClick={() =>
                  props.menu === "minimap"
                    ? props.onCloseMenu()
                    : props.onOpenMenu("minimap")
                }
              >
                <Icon icon={ChevronDown} />
              </ProductButton>
            </span>
            <span class="canvas-chrome-divider" aria-hidden="true" />
          </Show>
          <Show when={props.namedWires !== undefined}>
            <ProductButton
              variant="ghost"
              type="button"
              class="canvas-chrome-button"
              data-testid="named-wires-toggle"
              disabled={props.namedWires?.disabled || pending()}
              data-tooltip-label={message(
                props.namedWires?.shown
                  ? "canvas.corner.hideNamedWires"
                  : "canvas.corner.showNamedWires",
              )}
              aria-label={message(
                props.namedWires?.shown
                  ? "canvas.corner.hideNamedWires"
                  : "canvas.corner.showNamedWires",
              )}
              aria-pressed={props.namedWires?.shown === true}
              onClick={() => {
                void toggleNamedWires();
              }}
            >
              <Icon icon={Spline} />
            </ProductButton>
            <span class="canvas-chrome-divider" aria-hidden="true" />
          </Show>
          <ProductButton
            variant="ghost"
            type="button"
            class="canvas-chrome-button"
            data-testid="canvas-fit-view"
            data-tooltip-label={message("canvas.corner.fit")}
            aria-label={message("canvas.corner.fitShortcut")}
            onClick={props.onFit}
          >
            <Icon icon={Focus} />
          </ProductButton>
          <ProductButton
            variant="ghost"
            type="button"
            class="canvas-chrome-button canvas-zoom-level"
            data-testid="canvas-zoom-level"
            ref={zoomTrigger}
            data-tooltip-label={
              props.menu === "zoom"
                ? undefined
                : message("canvas.corner.zoomOptions")
            }
            aria-label={message("canvas.corner.zoomLabel", {
              percent: percent(),
            })}
            aria-haspopup="menu"
            aria-expanded={props.menu === "zoom"}
            onClick={() =>
              props.menu === "zoom"
                ? props.onCloseMenu()
                : props.onOpenMenu("zoom")
            }
          >
            <span>{percent()}%</span>
            <Icon icon={ChevronDown} />
          </ProductButton>
        </div>
        <Show when={props.minimapEnabled !== false && props.menu === "minimap"}>
          <div ref={menuElement} class="minimap-menu">
            <For each={MINIMAP_SWITCHES}>
              {(item) => {
                const label = () => message(`canvas.corner.minimap.${item.id}`);
                return (
                  <ProductButton
                    variant="ghost"
                    type="button"
                    role="switch"
                    class="minimap-setting-row"
                    data-testid={`minimap-toggle-${item.id}`}
                    aria-label={label()}
                    aria-checked={props.settings[item.id] === true}
                    onClick={() => props.onToggleSetting(item.id)}
                  >
                    <Icon icon={item.icon} />
                    <span>{label()}</span>
                    <span class="minimap-switch" aria-hidden="true">
                      <span />
                    </span>
                  </ProductButton>
                );
              }}
            </For>
            <ProductButton
              variant="ghost"
              type="button"
              role="switch"
              class="minimap-setting-row"
              data-testid="minimap-marker-toggle"
              aria-checked={props.settings["bookmarks"] === true}
              data-tooltip-label={message(
                "canvas.corner.minimap.bookmarks.tooltip",
              )}
              aria-label={message("canvas.corner.minimap.bookmarks.label")}
              onClick={() => props.onToggleSetting("bookmarks")}
            >
              <Icon icon={Bookmark} />
              <span>{message("canvas.corner.minimap.bookmarks")}</span>
              <span class="minimap-switch" aria-hidden="true">
                <span />
              </span>
            </ProductButton>
            <ProductScrollbar inside />
          </div>
        </Show>
        <Show when={props.menu === "zoom"}>
          <div
            ref={menuElement}
            class="canvas-zoom-menu"
            role="menu"
            aria-label={message("canvas.corner.zoomOptions")}
            data-testid="canvas-zoom-menu"
            onKeyDown={(event) => {
              // A digit typed anywhere in the menu starts the number field with it.
              if (
                !typing() &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                /^[0-9.]$/.test(event.key)
              ) {
                event.preventDefault();
                startTyping(event.key);
              }
            }}
          >
            <div class="canvas-zoom-row" data-testid="canvas-zoom-row">
              <Show
                when={typing()}
                fallback={
                  <CanvasClosedRow
                    label={message("canvas.corner.zoom")}
                    value={`${percent()}%`}
                    onOpen={() => startTyping()}
                    onStep={(direction) =>
                      props.onZoomBy(direction > 0 ? 1.2 : 1 / 1.2)
                    }
                    steps={{
                      decrease: {
                        label: message("canvas.corner.zoomOut"),
                        shortcut: props.shortcuts?.zoomOut,
                      },
                      increase: {
                        label: message("canvas.corner.zoomIn"),
                        shortcut: props.shortcuts?.zoomIn,
                      },
                    }}
                  />
                }
              >
                <label class="dinkster-canvas-field-row dinkster-canvas-closed-row canvas-zoom-field">
                  <span class="dinkster-canvas-field-label" aria-hidden="true">
                    {message("canvas.corner.zoom")}
                  </span>
                  <ProductTextInput
                    inputMode="decimal"
                    data-testid="canvas-zoom-input"
                    aria-label={message("canvas.corner.zoomField")}
                    value={typed()}
                    onInput={(event) => setTyped(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        applyTyped();
                      }
                    }}
                  />
                  <span aria-hidden="true">%</span>
                </label>
              </Show>
            </div>
            <ProductButton
              icon={ZoomIn}
              variant="ghost"
              type="button"
              role="menuitem"
              data-testid="canvas-zoom-in"
              onClick={() => props.onZoomBy(1.2)}
            >
              <span>{message("canvas.corner.zoomIn")}</span>
              <Show when={props.shortcuts?.zoomIn}>
                {(keys) => (
                  <span class="menu-shortcut">
                    <ProductShortcut keys={keys()} />
                  </span>
                )}
              </Show>
            </ProductButton>
            <ProductButton
              icon={ZoomOut}
              variant="ghost"
              type="button"
              role="menuitem"
              data-testid="canvas-zoom-out"
              onClick={() => props.onZoomBy(1 / 1.2)}
            >
              <span>{message("canvas.corner.zoomOut")}</span>
              <Show when={props.shortcuts?.zoomOut}>
                {(keys) => (
                  <span class="menu-shortcut">
                    <ProductShortcut keys={keys()} />
                  </span>
                )}
              </Show>
            </ProductButton>
            <ProductButton
              icon={RotateCcw}
              variant="ghost"
              type="button"
              role="menuitem"
              data-testid="canvas-zoom-reset"
              onClick={() => {
                props.onZoomTo(1);
                props.onCloseMenu();
              }}
            >
              <span>{message("canvas.corner.zoomReset")}</span>
            </ProductButton>
            <ProductScrollbar inside />
          </div>
        </Show>
      </div>
    </div>
  );
}
