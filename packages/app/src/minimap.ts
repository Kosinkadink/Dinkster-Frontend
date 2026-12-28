/**
 * Minimap: corner overview painted from the SAME installed scene and
 * occurrence-aware states the main canvas renders - no parallel state
 * derivation, so live and frozen tabs both depict exactly what the big
 * canvas shows (error red included). drawMinimap is a pure function; this
 * factory owns only the DPR backing store, the paint schedule, and the
 * pointer/wheel wiring.
 *
 * Framework-free by design: the host supplies the reactive context and
 * decides when to call
 * paint() (scene installs, overlay refreshes, resizes, settings toggles)
 * and computes bookmark markers with whatever signal-tracking discipline
 * its call site needs. This module never subscribes to anything except the
 * renderer's viewport.
 */

import {
  canvasPaintTokens,
  drawMinimapGraph,
  drawMinimapOverlay,
  minimapToWorld,
  minimapWheelViewport,
  trackControlKey,
  type CanvasRenderer,
  type MinimapInput,
  type MinimapTransform,
  type Scene,
  type Viewport,
  type WireStyle,
} from "@dinkster/canvas";
import type { NodeProgress } from "@dinkster/core";
import type { SettingsRegistry } from "./settings.js";

const MINIMAP_W = canvasPaintTokens.minimap.fallbackWidth;
const MINIMAP_H = canvasPaintTokens.minimap.fallbackHeight;

/** Shared scene projection for the corner overview and tab pictures. */
export function minimapSceneInput(
  sc: Scene,
  settings: SettingsRegistry,
  states: Readonly<Record<string, NodeProgress>> = {},
): Pick<
  MinimapInput,
  | "nodes"
  | "groups"
  | "nodeColors"
  | "renderErrorState"
  | "visibility"
  | "links"
  | "wireStyle"
  | "linkColors"
  | "reroutes"
> {
  return {
    nodes: sc.nodes.map((n) => {
      const state = states[n.id]?.state;
      return {
        x: n.x,
        y: n.y,
        width: n.layout.width,
        height: n.layout.height,
        bypassed: n.node.mode === "bypassed",
        minimized: n.layout.minimized === true,
        ...(n.color !== undefined ? { color: n.color } : {}),
        ...(state !== undefined ? { state } : {}),
      };
    }),
    groups: sc.groups.map((g) => ({
      x: g.x,
      y: g.y,
      width: g.width,
      height: g.height,
      ...(g.color !== undefined ? { color: g.color } : {}),
    })),
    nodeColors: settings.get<boolean>("canvas.minimap.nodes"),
    renderErrorState: settings.get<boolean>("canvas.minimap.errors"),
    visibility: { groups: settings.get<boolean>("canvas.minimap.groups") },
    links: settings.get<boolean>("canvas.minimap.noodles")
      ? sc.links
          .filter((link) => link.hidden !== true)
          .map((link) => ({
            from: { x: link.x1, y: link.y1 },
            to: { x: link.x2, y: link.y2 },
            ...(link.typeName !== undefined ? { typeName: link.typeName } : {}),
          }))
      : [],
    linkColors: settings.get<boolean>("canvas.minimap.nodes"),
    wireStyle: settings.get<WireStyle>("canvas.wireStyle"),
    reroutes: settings.get<boolean>("canvas.minimap.noodles")
      ? sc.reroutes.map((r) => ({ x: r.x, y: r.y }))
      : [],
  };
}

/**
 * Height cap (CSS px) for a menu that opens straight above the bar under the
 * minimap, over the minimap: it reaches no higher than the usable stage top
 * (the caller lowers it below any floating top toolbar), scrolling past that.
 * Coordinates are viewport CSS px.
 */
export function cornerMenuMaxHeight(barTop: number, stageTop: number): number {
  const gap = 6; // between the bar and the menu
  const margin = 8; // minimum clearance from the stage edge
  return Math.max(120, barTop - stageTop - gap - margin);
}

/** Bookmark slot digit at a saved camera's world center. */
export interface MinimapMarker {
  readonly x: number;
  readonly y: number;
  readonly label: string;
}

export interface MinimapHandle {
  /** Repaint synchronously from the renderer's installed scene. */
  paint(): void;
  /** Replace the projected execution states used for node tinting. */
  setStates(states: Readonly<Record<string, NodeProgress>>): void;
  dispose(): void;
}

export function setupMinimap(deps: {
  /** The minimap canvas element. */
  canvas: HTMLCanvasElement;
  /** The main canvas: viewport centering + zoom limits use its CSS size. */
  mainCanvas: HTMLCanvasElement;
  renderer: CanvasRenderer;
  settings: SettingsRegistry;
  /** Bookmark markers for the CURRENT view; evaluated on every paint. */
  markers: () => readonly MinimapMarker[];
}): MinimapHandle {
  const { canvas, mainCanvas, renderer, settings } = deps;
  let states: Readonly<Record<string, NodeProgress>> = {};
  const handle = setupMinimapSurface({
    canvas,
    scene: () => renderer.getScene(),
    graph: (sc) => minimapSceneInput(sc, settings, states),
    viewport: () => ({
      ...renderer.getViewport(),
      canvasWidth: mainCanvas.clientWidth,
      canvasHeight: mainCanvas.clientHeight,
    }),
    setViewport: (viewport) => renderer.setViewport(viewport),
    zoomViewport: (viewport) =>
      renderer.setViewport(viewport, { interactiveZoom: true }),
    tokens: () => renderer.getTokens(),
    overlay: () => ({
      remoteViewports: renderer
        .getPresence()
        .flatMap((actor) =>
          actor.view === undefined
            ? []
            : [{ ...actor.view, color: actor.color }],
        ),
      markers: deps.markers(),
    }),
  });
  const unsubscribe = renderer.onViewportChange(handle.refreshViewport);
  return {
    paint: handle.paint,
    setStates(next) {
      states = next;
      handle.invalidate();
    },
    dispose() {
      unsubscribe();
      handle.dispose();
    },
  };
}

/** Shared drawing, backing store and navigation for workflow overviews. */
export function setupMinimapSurface<Scene>(deps: {
  canvas: HTMLCanvasElement;
  scene: () => Scene;
  graph: (
    scene: Scene,
  ) => Pick<
    MinimapInput,
    | "nodes"
    | "groups"
    | "nodeColors"
    | "renderErrorState"
    | "visibility"
    | "links"
    | "linkColors"
    | "reroutes"
  >;
  viewport: () => NonNullable<MinimapInput["viewport"]>;
  setViewport: (viewport: Viewport) => void;
  zoomViewport?: (viewport: Viewport) => void;
  tokens: () => MinimapInput["tokens"];
  overlay?: () => Pick<MinimapInput, "remoteViewports" | "markers">;
}) {
  const { canvas } = deps;
  const controlKey = trackControlKey(window);
  let tf: MinimapTransform | undefined;
  const graphCanvas =
    typeof OffscreenCanvas === "undefined"
      ? canvas.ownerDocument.createElement("canvas")
      : new OffscreenCanvas(1, 1);
  let graphDirty = true;
  let graphScene: Scene | undefined;
  let graphEmpty = true;

  let hovered = false;
  function paint(graphChanged = true): void {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || MINIMAP_W;
    const height = canvas.clientHeight || MINIMAP_H;
    const backingWidth = Math.round(width * dpr);
    const backingHeight = Math.round(height * dpr);
    graphDirty ||= graphChanged;
    if (
      canvas.width !== backingWidth ||
      canvas.height !== backingHeight ||
      graphCanvas.width !== backingWidth ||
      graphCanvas.height !== backingHeight
    ) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
      graphCanvas.width = backingWidth;
      graphCanvas.height = backingHeight;
      graphDirty = true;
    }
    const sc = deps.scene();
    if (graphDirty || graphScene !== sc || graphEmpty) {
      const graph = deps.graph(sc);
      graphEmpty = graph.nodes.length + (graph.groups?.length ?? 0) === 0;
      const graphContext = graphCanvas.getContext("2d") as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D;
      graphContext.save();
      graphContext.scale(dpr, dpr);
      tf = drawMinimapGraph(graphContext, {
        width,
        height,
        ...graph,
        viewport: deps.viewport(),
        tokens: deps.tokens(),
      });
      graphContext.restore();
      graphScene = sc;
      graphDirty = false;
    }
    ctx.clearRect(0, 0, backingWidth, backingHeight);
    ctx.drawImage(graphCanvas, 0, 0);
    ctx.save();
    ctx.scale(dpr, dpr);
    if (tf)
      drawMinimapOverlay(ctx, tf, {
        width,
        height,
        viewport: deps.viewport(),
        ...deps.overlay?.(),
        hovered,
        tokens: deps.tokens(),
      });
    ctx.restore();
  }

  let frame = 0;
  const schedule = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint(false);
    });
  };
  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(schedule)
      : undefined;
  resizeObserver?.observe(canvas);

  const localPoint = (
    e: Pick<MouseEvent, "clientX" | "clientY">,
  ): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left - canvas.clientLeft,
      y: e.clientY - rect.top - canvas.clientTop,
    };
  };

  /** Center the clicked/dragged minimap point in the main canvas, keeping zoom. */
  function jump(e: PointerEvent): void {
    if (!tf) return;
    const point = localPoint(e);
    const w = minimapToWorld(tf, point.x, point.y);
    const vp = deps.viewport();
    deps.setViewport({
      x: vp.canvasWidth / 2 - w.x * vp.scale,
      y: vp.canvasHeight / 2 - w.y * vp.scale,
      scale: vp.scale,
    });
  }
  let dragging = false;
  const onPointerEnter = (): void => {
    hovered = true;
    schedule();
  };
  const onPointerLeave = (): void => {
    hovered = false;
    schedule();
  };
  const onPointerDown = (e: PointerEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    jump(e);
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (dragging) jump(e);
  };
  const onPointerUp = (e: PointerEvent): void => {
    dragging = false;
    if (canvas.hasPointerCapture?.(e.pointerId))
      canvas.releasePointerCapture(e.pointerId);
  };
  // Browser-cancelled gestures deliver no pointerup, so both cancellation
  // and capture loss must end the drag explicitly.
  const onPointerCancel = (): void => {
    dragging = false;
  };
  const onLostPointerCapture = (): void => {
    dragging = false;
  };
  // A minimap wheel first jumps to the pointed world location, then zooms
  // around the now-centered point with the main canvas curve and limits.
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (!tf) return;
    const point = localPoint(e);
    const vp = deps.viewport();
    (deps.zoomViewport ?? deps.setViewport)(
      minimapWheelViewport(
        tf,
        point.x,
        point.y,
        vp,
        vp.canvasWidth,
        vp.canvasHeight,
        {
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          ctrlKey: e.ctrlKey,
          controlKeyDown: controlKey.isDown(),
        },
      ),
    );
  };
  canvas.addEventListener("pointerenter", onPointerEnter);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("lostpointercapture", onLostPointerCapture);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  paint();

  return {
    paint,
    refreshViewport: schedule,
    invalidate() {
      graphDirty = true;
    },
    dispose() {
      if (frame) cancelAnimationFrame(frame);
      controlKey.dispose();
      resizeObserver?.disconnect();
      canvas.removeEventListener("pointerenter", onPointerEnter);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("lostpointercapture", onLostPointerCapture);
      canvas.removeEventListener("wheel", onWheel);
    },
  };
}
