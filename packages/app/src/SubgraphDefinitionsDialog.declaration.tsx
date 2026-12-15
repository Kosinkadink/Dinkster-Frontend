import { SubgraphDefinitionsDialog } from "./SubgraphDefinitionsDialog.js";
import type { AppState } from "./app-state.js";
import type { PanelDescriptor } from "./panels.js";

export function subgraphDefinitionsPanel(context: {
  message: (key: string) => string;
  app: AppState;
}): PanelDescriptor {
  return {
    id: "subgraph-definitions",
    get title() {
      return context.message("shell.panel.subgraphDefinitions.title");
    },
    get description() {
      return context.message("shell.panel.subgraphDefinitions.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.subgraphDefinitions.title");
    },
    placement: "modal",
    allowedPlacements: ["modal"],
    order: 17,
    component: () => <SubgraphDefinitionsDialog app={context.app} />,
  };
}
