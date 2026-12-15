import type { ComponentProps } from "solid-js";
import FolderOpen from "lucide-solid/icons/folder-open";
import { StoragePanel } from "./StoragePanel.js";
import type { PanelDescriptor, SurfaceContext } from "./panels.js";

export function storagePanel(context: {
  message: (key: string) => string;
  props: (surface: SurfaceContext) => ComponentProps<typeof StoragePanel>;
}): PanelDescriptor {
  return {
    id: "storage",
    get title() {
      return context.message("storagePanel.title");
    },
    icon: FolderOpen,
    get description() {
      return context.message("storagePanel.description");
    },
    get ariaLabel() {
      return context.message("storagePanel.title");
    },
    placement: "dock",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 29,
    toggleTestId: "storage-sidebar-toggle",
    component: (surface) => <StoragePanel {...context.props(surface)} />,
  };
}
