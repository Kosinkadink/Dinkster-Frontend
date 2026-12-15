import { createComponent } from "solid-js";
import type { ExtensionPanelContributionV1 } from "@dinkster/core";
import { HostUiProviderHost } from "./host-ui.js";
import type { PanelDescriptor } from "./panels.js";

export function extensionPanel(context: {
  panel: ExtensionPanelContributionV1;
  commands: Parameters<typeof HostUiProviderHost>[0]["commands"];
  replaceProblems: Parameters<typeof HostUiProviderHost>[0]["replaceProblems"];
}): PanelDescriptor {
  const { panel } = context;
  const placement =
    panel.slot === "sidebar.left"
      ? "dock"
      : panel.slot === "sidebar.right"
        ? "rail"
        : "bottom";
  const owner = Symbol(`extension-panel:${panel.id}`);
  return {
    id: panel.id,
    title: panel.title ?? panel.id.slice(panel.id.lastIndexOf(".") + 1),
    placement,
    allowedPlacements: [placement],
    order: panel.order ?? 0,
    component: () =>
      createComponent(HostUiProviderHost, {
        owner,
        provider: panel.provider,
        surface: "panel",
        data: { panel: panel.id, slot: panel.slot },
        commands: context.commands,
        replaceProblems: context.replaceProblems,
        errorText: "Unable to render extension panel.",
      }),
  };
}
