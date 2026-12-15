import type { ComponentProps } from "solid-js";
import Blocks from "lucide-solid/icons/blocks";
import { ExtensionsPanel } from "./ExtensionsPanel.js";
import type { PanelDescriptor } from "./panels.js";

export function extensionsPanel(context: {
  message: (key: string) => string;
  props: () => ComponentProps<typeof ExtensionsPanel>;
}): PanelDescriptor {
  return {
    id: "extensions",
    get title() {
      return context.message("shell.panel.extensions.title");
    },
    icon: Blocks,
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 20,
    toggleTestId: "extensions-toggle",
    component: () => <ExtensionsPanel {...context.props()} />,
  };
}
