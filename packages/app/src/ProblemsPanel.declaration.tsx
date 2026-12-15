import type { ComponentProps } from "solid-js";
import { ProblemsPanel } from "./ProblemsPanel.js";
import type { PanelDescriptor } from "./panels.js";

export function problemsPanel(context: {
  message: (key: string) => string;
  indicator: NonNullable<PanelDescriptor["indicator"]>;
  props: () => ComponentProps<typeof ProblemsPanel>;
}): PanelDescriptor {
  return {
    id: "problems",
    get title() {
      return context.message("shell.panel.problems.title");
    },
    placement: "rail",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 20,
    indicator: context.indicator,
    component: () => <ProblemsPanel {...context.props()} />,
  };
}
