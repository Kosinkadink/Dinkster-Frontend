import {
  buildScene,
  canvasColorsForTheme,
  canvasPaintTokens,
  canvasTypePaintForTheme,
  defaultTokens,
  drawMinimapGraph,
} from "@dinkster/canvas";
import { documentResolver } from "@dinkster/core";
import type { TooltipContent } from "@dinkster/ui";
import type { AppState } from "./app-state.js";
import { canvasMeasures } from "./canvas-measures.js";
import { projectExecutionNodeStates } from "./execution-projection.js";
import { minimapSceneInput } from "./minimap.js";

/** Resolve only when help opens, without mounting or activating an editor. */
export function tabPicture(
  app: AppState,
  tabId: string,
): TooltipContent["picture"] {
  const tab = app.tabs
    .get()
    .find((tab) => tab.id === tabId && tab.editorKind === "graph");
  if (!tab) return undefined;
  const registry = app.registryForTab(tab) ?? app.keptRegistryForTab(tab);
  // Until definitions arrive, a nonempty document's geometry is not known.
  const doc = tab.store.doc;
  if (!registry && Object.keys(doc.graphs[doc.root]?.nodes ?? {}).length > 0)
    return undefined;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const width = canvasPaintTokens.minimap.fallbackWidth * 1.25;
  const height = canvasPaintTokens.minimap.fallbackHeight * 1.25;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.scale(dpr, dpr);
  const tokens = {
    ...defaultTokens,
    colors: canvasColorsForTheme("dark"),
    ...canvasTypePaintForTheme("dark"),
  };
  const scene = buildScene({
    document: doc,
    graphId: doc.root,
    resolve: documentResolver(
      doc,
      (type) => app.virtualNodeSchema(type) ?? registry?.resolve(type),
    ),
    tokens,
    ...canvasMeasures(() => app.widgetRegistryForTab(tab)),
    seedControllerEnabled: app.settings.get<boolean>(
      "features.seedController.enabled",
    ),
    renderVirtualNode: (node) =>
      app.virtualNodeKinds.get(node.type)?.render(node),
  });
  const execution = app.executionForTab(tab);
  const states =
    execution === undefined
      ? {}
      : projectExecutionNodeStates({
          states: execution.nodes,
          logs: execution.logs,
          scene,
          instancePath: [],
          toSource: execution.artifact?.provenance.toSource,
        });
  drawMinimapGraph(ctx, {
    width,
    height,
    tokens,
    ...minimapSceneInput(scene, app.settings, states),
  });
  return { src: canvas.toDataURL(), width, height };
}
