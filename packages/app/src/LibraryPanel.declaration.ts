import Library from "lucide-solid/icons/library";
import type { PanelDescriptor } from "./panels.js";

export function libraryPanel(context: {
  message: (key: string) => string;
  component: PanelDescriptor["component"];
}): PanelDescriptor {
  return {
    id: "library",
    get title() {
      return context.message("shell.panel.library.title");
    },
    icon: Library,
    get description() {
      return context.message("shell.panel.library.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.library.ariaLabel");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 10,
    toggleTestId: "library-toggle",
    component: context.component,
  };
}
