import type { PanelDescriptor } from "./panels.js";

export function runsPanel(context: {
  message: (key: string) => string;
  component: PanelDescriptor["component"];
}): PanelDescriptor {
  return {
    id: "runs",
    get title() {
      return context.message("shell.panel.runs.title");
    },
    placement: "rail",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 10,
    component: context.component,
  };
}
