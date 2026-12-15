import ScrollText from "lucide-solid/icons/scroll-text";
import type { PanelDescriptor } from "./panels.js";

export function logsPanel(context: {
  message: (key: string) => string;
  component: PanelDescriptor["component"];
}): PanelDescriptor {
  return {
    id: "logs",
    get title() {
      return context.message("shell.panel.log.title");
    },
    icon: ScrollText,
    get description() {
      return context.message("shell.panel.log.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.log.title");
    },
    placement: "bottom",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 20,
    toggleTestId: "logs-toggle",
    component: context.component,
  };
}
