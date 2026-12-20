import { t } from "@dinkster/core";
import { defaultTokens } from "@dinkster/canvas";
import { registerAutomaticFixSettings } from "./automatic-fixes.js";
import { registerLocaleSetting } from "./locale.js";
import type { SettingsRegistry } from "./settings.js";

/** Preferences available before a project or engine is opened. */
export function registerAppSettings(settings: SettingsRegistry): void {
  settings.register({
    id: "canvas.bundleNearbyWires",
    get name() {
      return t("settings.canvas.bundleNearbyWires.name");
    },
    get description() {
      return t("settings.canvas.bundleNearbyWires.description");
    },
    type: "boolean",
    defaultValue: false,
  });
  settings.register({
    id: "canvas.wireStyle",
    get name() {
      return t("settings.canvas.wireStyle.name");
    },
    type: "combo",
    defaultValue: "curves",
    get options() {
      return [
        { value: "curves", label: t("settings.canvas.wireStyle.curves") },
        { value: "straight", label: t("settings.canvas.wireStyle.straight") },
        { value: "linear", label: t("settings.canvas.wireStyle.linear") },
        { value: "soft-elbows", label: t("settings.canvas.wireStyle.softElbows") },
      ];
    },
  });
  settings.register({
    id: "canvas.grid.visible",
    get name() {
      return t("settings.canvas.grid.visible");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.textSpellcheck",
    get name() {
      return t("settings.canvas.textSpellcheck");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.moveNodesAsideForSubgraphs",
    get name() {
      return t("settings.canvas.moveNodesAsideForSubgraphs.name");
    },
    get description() {
      return t("settings.canvas.moveNodesAsideForSubgraphs.description");
    },
    type: "boolean",
    defaultValue: false,
  });
  settings.register({
    id: "canvas.detailMode",
    get name() {
      return t("settings.canvas.detailMinPercent.name");
    },
    get description() {
      return t("settings.canvas.detailMode.description");
    },
    type: "combo",
    defaultValue: "automatic",
    get options() {
      return [
        {
          value: "automatic",
          label: t("settings.canvas.detailMode.automatic"),
        },
        { value: "fixed", label: t("settings.canvas.detailMode.fixed") },
      ];
    },
  });
  settings.register({
    id: "canvas.detailMinPercent",
    get name() {
      return t("settings.canvas.detailMinPercent.fixedName");
    },
    get description() {
      return t("settings.canvas.detailMinPercent.description");
    },
    type: "number",
    defaultValue: defaultTokens.detailMinScale * 100,
    min: 10,
    max: 75,
    step: 1,
  });
  registerLocaleSetting(settings);
  settings.register({
    id: "diagnostics.frameRate",
    get name() {
      return t("settings.diagnostics.frameRate.name");
    },
    get description() {
      return t("settings.diagnostics.frameRate.description");
    },
    type: "boolean",
    defaultValue: false,
  });
  registerAutomaticFixSettings(settings);
  settings.register({
    id: "canvas.bookmarkTransitions",
    get name() {
      return t("settings.canvas.bookmarkTransitions");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.smoothWheelZoom",
    get name() {
      return t("settings.canvas.smoothWheelZoom.name");
    },
    get description() {
      return t("settings.canvas.smoothWheelZoom.description");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.scrollBehavior",
    get name() {
      return t("settings.canvas.scrollBehavior.name");
    },
    type: "combo",
    defaultValue: "zoom",
    get description() {
      return t("settings.canvas.scrollBehavior.description");
    },
    get options() {
      return [
        {
          value: "zoom",
          label: t("settings.canvas.scrollBehavior.option.zoom"),
        },
        { value: "pan", label: t("settings.canvas.scrollBehavior.option.pan") },
      ];
    },
  });
  settings.register({
    id: "canvas.minimap.visible",
    get name() {
      return t("settings.canvas.minimap.visible");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.minimap.size",
    get name() {
      return t("settings.canvas.minimap.size");
    },
    type: "combo",
    defaultValue: "small",
    get options() {
      return [
        { value: "small", label: t("settings.canvas.minimap.size.small") },
        { value: "medium", label: t("settings.canvas.minimap.size.medium") },
        { value: "large", label: t("settings.canvas.minimap.size.large") },
      ];
    },
  });
  settings.register({
    id: "canvas.minimap.nodes",
    get name() {
      return t("settings.canvas.minimap.nodes");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.minimap.noodles",
    get name() {
      return t("settings.canvas.minimap.noodles");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.minimap.groups",
    get name() {
      return t("settings.canvas.minimap.groups");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.minimap.errors",
    get name() {
      return t("settings.canvas.minimap.errors");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "canvas.minimap.bookmarks",
    get name() {
      return t("settings.canvas.minimap.bookmarks");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "features.namedNets.enabled",
    get name() {
      return t("settings.features.namedNets");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "features.seedController.enabled",
    get name() {
      return t("settings.features.seedController");
    },
    type: "boolean",
    defaultValue: true,
  });
  settings.register({
    id: "features.appView.enabled",
    get name() {
      return t("settings.features.appView");
    },
    type: "boolean",
    defaultValue: false,
  });
  settings.register({
    id: "tooltips.delayMs",
    get name() {
      return t("settings.tooltips.delayMs");
    },
    type: "number",
    defaultValue: 500,
    min: 0,
    max: 5000,
    step: 50,
  });
  settings.register({
    id: "execution.previews",
    get name() {
      return t("settings.execution.previews.name");
    },
    type: "combo",
    // Previews cost compute/VRAM on every sampling step and are opt-in.
    defaultValue: "off",
    get description() {
      return t("settings.execution.previews.description");
    },
    get options() {
      return [
        { value: "off", label: t("settings.execution.previews.option.off") },
        {
          value: "cheap",
          label: t("settings.execution.previews.option.cheap"),
        },
        {
          value: "quality",
          label: t("settings.execution.previews.option.quality"),
        },
        { value: "auto", label: t("settings.execution.previews.option.auto") },
      ];
    },
  });
  settings.register({
    id: "execution.mirrorPreviews",
    get name() {
      return t("settings.execution.mirrorPreviews.name");
    },
    type: "boolean",
    defaultValue: true,
    get description() {
      return t("settings.execution.mirrorPreviews.description");
    },
  });
  settings.register({
    id: "execution.videoAutoplay",
    get name() {
      return t("settings.execution.videoAutoplay.name");
    },
    type: "boolean",
    defaultValue: false,
    get description() {
      return t("settings.execution.videoAutoplay.description");
    },
  });
}
