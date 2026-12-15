import Images from "lucide-solid/icons/images";
import type { PanelDescriptor } from "./panels.js";

export function assetsPanel(context: {
  message: (key: string) => string;
  component: PanelDescriptor["component"];
}): PanelDescriptor {
  return {
    id: "assets",
    get title() {
      return context.message("shell.panel.assets.title");
    },
    icon: Images,
    get description() {
      return context.message("shell.panel.assets.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.assets.title");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 15,
    toggleTestId: "assets-toggle",
    component: context.component,
  };
}
