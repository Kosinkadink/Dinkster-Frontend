import type { DinksterConnection, MountSettings } from "@dinkster/client";
import { dataRead } from "./data-invalidation.js";
import {
  engineModelSettingsRead,
  engineMountSettingsRead,
} from "./engine-reads.js";

/** Stored names the engine creates; they read as words. A name the person gave is shown as given. */
export const placeWords = [
  "models",
  "output",
  "imports",
  "input",
  "downloads",
] as const;

/** The name Storage shows for a place, separate from its storage id. */
export function placeLabel(
  message: (key: string) => string,
  place: string | { readonly id: string; readonly name?: string },
): string {
  if (typeof place !== "string" && place.name !== undefined) return place.name;
  const id = typeof place === "string" ? place : place.id;
  return (placeWords as readonly string[]).includes(id)
    ? message(`storagePanel.place.${id}`)
    : id;
}

export const normalizedPath = (value: string) =>
  value.replaceAll("\\", "/").replace(/\/+$/, "");

export interface SavePlaceSettings extends MountSettings {
  /** Per-kind entries stay usable by stored targets without cluttering the list. */
  readonly hiddenMounts?: readonly string[];
}

/** All mount facts, with only generated per-kind entries hidden from new choices. */
export async function fetchSavePlaces(
  connection: Pick<
    DinksterConnection,
    "fetchMountSettings" | "fetchModelSettings"
  > &
    Partial<
      Pick<
        DinksterConnection,
        | "baseUrl"
        | "project"
        | "mountSettingsEtag"
        | "modelSettingsEtag"
        | "onMountsChanged"
        | "principalGeneration"
        | "usesSharedTransport"
      >
    >,
): Promise<SavePlaceSettings> {
  const [settings, models] = await Promise.all([
    engineMountSettingsRead(connection)(),
    engineModelSettingsRead(connection)(),
  ]);
  return {
    ...settings,
    hiddenMounts: [
      ...new Set([
        ...models.locations.flatMap((location) => location.mounts),
        ...settings.mounts
          .filter((mount) => mount.source === "shared-models")
          .map((mount) => mount.id),
      ]),
    ],
  };
}

export function savePlacesRead(connection: DinksterConnection) {
  return dataRead(
    connection,
    "mount-locations",
    ["save-places", connection.principalGeneration.get()],
    () => fetchSavePlaces(connection),
    { live: false, retainOnFailure: false },
  );
}
