import { t } from "@dinkster/core";
import { NodeHelpPanel } from "./NodeHelpPanel.js";
import type { AppState } from "../app-state.js";
import type { PanelDescriptor } from "../panels.js";

export function nodeHelpPanel(context: {
  app: AppState;
  locale: () => { readonly tag: string };
}): PanelDescriptor {
  return {
    id: "node-help",
    get title() {
      context.locale();
      return t("nodeHelp.panel.title");
    },
    get description() {
      context.locale();
      return t("nodeHelp.panel.description");
    },
    get ariaLabel() {
      context.locale();
      return t("nodeHelp.panel.ariaLabel");
    },
    placement: "rail",
    allowedPlacements: ["dock", "rail", "bottom", "floating", "window"],
    order: 30,
    component: () => (
      <NodeHelpPanel app={context.app} locale={context.locale().tag} />
    ),
  };
}
