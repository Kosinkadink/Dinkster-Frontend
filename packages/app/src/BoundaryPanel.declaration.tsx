import { BoundaryPanel } from "./BoundaryPanel.js";
import type { AppState } from "./app-state.js";
import type { PanelDescriptor } from "./panels.js";

export function boundaryPanel(context: {
  message: (key: string) => string;
  app: AppState;
  when: () => boolean;
}): PanelDescriptor {
  return {
    id: "boundary",
    get title() {
      return context.message("shell.panel.boundary.title");
    },
    placement: "rail",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 40,
    when: context.when,
    component: () => <BoundaryPanel app={context.app} />,
  };
}
