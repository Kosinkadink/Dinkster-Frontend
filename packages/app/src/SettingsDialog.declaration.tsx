import type { Component } from "solid-js";
import type { PanelDescriptor } from "./panels.js";

export function settingsPanel(context: {
  message: (key: string) => string;
  content: Component<{ modal?: boolean }>;
}): PanelDescriptor {
  return {
    id: "settings",
    get title() {
      return context.message("shell.panel.settings.title");
    },
    placement: "modal",
    allowedPlacements: ["modal"],
    order: 19,
    component: () => <context.content modal />,
  };
}
