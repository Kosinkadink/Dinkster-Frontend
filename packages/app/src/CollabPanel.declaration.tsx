import { CollabPanel } from "./CollabPanel.js";
import type { AppState } from "./app-state.js";
import type { PanelDescriptor } from "./panels.js";

export function collabPanel(context: {
  message: (key: string) => string;
  app: AppState;
}): PanelDescriptor {
  return {
    id: "collab",
    get title() {
      return context.message("shell.panel.workspace.title");
    },
    get description() {
      return context.message("shell.panel.workspace.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.workspace.title");
    },
    placement: "modal",
    allowedPlacements: ["modal"],
    order: 20,
    component: (surface) => (
      <CollabPanel
        app={context.app}
        requestClose={() => surface.requestClose()}
      />
    ),
  };
}
