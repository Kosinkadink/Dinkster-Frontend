import type { ComponentProps } from "solid-js";
import Server from "lucide-solid/icons/server";
import { BackendsPanel } from "./BackendsPanel.js";
import type { PanelDescriptor } from "./panels.js";

export function backendsPanel(context: {
  message: (key: string) => string;
  props: () => ComponentProps<typeof BackendsPanel>;
}): PanelDescriptor {
  return {
    id: "backends",
    get title() {
      return context.message("shell.panel.backends.title");
    },
    icon: Server,
    get description() {
      return context.message("shell.panel.backends.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.backends.title");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 30,
    toggleTestId: "backends-sidebar-toggle",
    component: () => <BackendsPanel {...context.props()} />,
  };
}
