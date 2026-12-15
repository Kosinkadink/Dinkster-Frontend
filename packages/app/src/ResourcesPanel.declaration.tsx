import type { ComponentProps } from "solid-js";
import Database from "lucide-solid/icons/database";
import { ResourcesPanel } from "./ResourcesPanel.js";
import type { PanelDescriptor } from "./panels.js";

export function memoryPanel(context: {
  message: (key: string) => string;
  props: () => ComponentProps<typeof ResourcesPanel>;
}): PanelDescriptor {
  return {
    id: "memory",
    get title() {
      return context.message("shell.panel.memory.title");
    },
    icon: Database,
    get description() {
      return context.message("shell.panel.memory.description");
    },
    get ariaLabel() {
      return context.message("shell.panel.memory.ariaLabel");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 35,
    toggleTestId: "memory-sidebar-toggle",
    component: () => <ResourcesPanel {...context.props()} />,
  };
}
