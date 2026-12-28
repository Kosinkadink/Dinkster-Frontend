import {
  canonicalJson,
  fnv1a64,
  graphFeaturesFromDinksterWire,
  mergeableTypesFromDinksterWire,
  packsFromDinksterWire,
  parseDinksterNodes,
  replacementsHeaderFromDinksterWire,
  schemaForEditorRole,
  schemaForHostRole,
  serverInfoFromDinksterWire,
  sha256Hex,
  typeAcceptanceFromDinksterWire,
  typeDisplayNamesForCatalog,
  typeOwnersFromDinksterWire,
  uploadLimitsFromDinksterWire,
  type ConnectionId,
  type DinksterNodesPayload,
  type EffectiveExtensionSnapshot,
  type Json,
  type SchemaResolver,
} from "@dinkster/core";
import type { FetchLike, SchemaRegistry } from "./connection-contract.js";
import { supervisorApi } from "./routes/index.js";
import { ProjectsRoutes } from "./routes/projects.js";

/** Build a SchemaRegistry from a native /api/nodes payload. */
export function buildDinksterRegistry(
  connection: ConnectionId,
  raw: DinksterNodesPayload,
  extensionSnapshotPair?: {
    readonly digest: string;
    readonly snapshot: EffectiveExtensionSnapshot;
  },
): SchemaRegistry {
  const parsed = parseDinksterNodes(raw);
  const schemas = new Map(parsed.schemas);
  const unreadableNodes = new Map<
    string,
    { displayName?: string; pack?: string }
  >();
  if (typeof raw.nodes === "object" && raw.nodes !== null) {
    for (const [type, entry] of Object.entries(raw.nodes)) {
      if (schemas.has(type)) continue;
      const wire =
        typeof entry === "object" && entry !== null
          ? (entry as Record<string, unknown>)
          : {};
      unreadableNodes.set(type, {
        ...(typeof wire["displayName"] === "string" &&
        wire["displayName"].trim() !== ""
          ? { displayName: wire["displayName"] }
          : {}),
        ...(typeof wire["pack"] === "string" ? { pack: wire["pack"] } : {}),
      });
    }
  }
  const server = serverInfoFromDinksterWire(raw);
  const consent = "runConsent" in raw ? raw.runConsent : undefined;
  const replacementsHeader = replacementsHeaderFromDinksterWire(raw);
  const graphFeatures = graphFeaturesFromDinksterWire(raw);
  const mergeableTypes = mergeableTypesFromDinksterWire(raw);
  const uploadLimits = uploadLimitsFromDinksterWire(raw);
  const packs = packsFromDinksterWire(raw);
  const typeDisplayNames = typeDisplayNamesForCatalog(
    typeOwnersFromDinksterWire(raw),
    new Set(packs.keys()),
    schemas.values(),
  );
  const typeAcceptance = typeAcceptanceFromDinksterWire(raw);
  // Additive fields, absent on older backends: epoch is a positive int
  // (surface generation), composing is present-only-when-true.
  const epoch =
    typeof raw.epoch === "number" &&
    Number.isInteger(raw.epoch) &&
    raw.epoch > 0
      ? raw.epoch
      : undefined;
  const resolve: SchemaResolver = Object.assign(
    (type: string) => schemas.get(type),
    {
      forEditorRole: (role: string) =>
        schemaForEditorRole(schemas.values(), role),
      forHostRole: (name: string) => schemaForHostRole(schemas.values(), name),
      typeDisplayNames,
      ...(typeAcceptance === undefined
        ? {}
        : { typeAcceptance: () => typeAcceptance }),
    },
  );
  return {
    connection,
    hash: fnv1a64(
      canonicalJson(schemaIdentityWithoutWidgetPresentation(raw) as Json),
    ),
    schemas,
    diagnostics: parsed.diagnostics,
    resolve,
    unreadableNodes,
    packs,
    typeDisplayNames,
    ...(consent && typeof consent === "object" &&
    "identityOrigin" in consent && typeof consent.identityOrigin === "string" &&
    "nodeTypes" in consent && Array.isArray(consent.nodeTypes) &&
    consent.nodeTypes.every((type) => typeof type === "string")
      ? { runConsent: { identityOrigin: consent.identityOrigin, nodeTypes: new Set<string>(consent.nodeTypes) } }
      : {}),
    ...(server !== undefined ? { server } : {}),
    ...(graphFeatures !== undefined ? { graphFeatures } : {}),
    ...(mergeableTypes !== undefined ? { mergeableTypes } : {}),
    ...(uploadLimits !== undefined ? { uploadLimits } : {}),
    ...(extensionSnapshotPair !== undefined ? { extensionSnapshotPair } : {}),
    ...(epoch !== undefined ? { epoch } : {}),
    ...(raw.composing === true ? { composing: true as const } : {}),
    ...(replacementsHeader !== undefined
      ? {
          replacements: {
            hash: replacementsHeader.hash,
            sources: new Set(replacementsHeader.sources),
          },
        }
      : {}),
  };
}

const REMOTE_POLICY_FIELDS = new Set([
  "controlAfterRefresh",
  "timeoutMs",
  "maxRetries",
  "refreshMs",
]);
const COMBO_OPTION_PRESENTATION_FIELDS = new Set(["label", "info", "folder"]);
const MULTI_COMBO_PRESENTATION_FIELDS = new Set(["placeholder", "chip"]);

/** Widget policy/catalog presentation is never schema cache identity. */
function schemaIdentityWithoutWidgetPresentation(
  value: unknown,
  remote = false,
  comboOption = false,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      schemaIdentityWithoutWidgetPresentation(entry, false, comboOption),
    );
  }
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  const comboWidget =
    record["type"] === "COMBO" || record["type"] === "MULTI_COMBO";
  const multiComboWidget = record["type"] === "MULTI_COMBO";
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) =>
      key === "hasDocs" ||
      key === "typeOwners" ||
      (record["role"] === "input" && key === "socketless") ||
      (record["role"] === "input" &&
        (key === "acceptsStorage" ||
          key === "acceptsStream" ||
          key === "acceptsList") &&
        entry === false) ||
      (comboOption && COMBO_OPTION_PRESENTATION_FIELDS.has(key)) ||
      (multiComboWidget && MULTI_COMBO_PRESENTATION_FIELDS.has(key)) ||
      (remote && REMOTE_POLICY_FIELDS.has(key))
        ? []
        : [
            [
              key,
              key === "default"
                ? entry
                : schemaIdentityWithoutWidgetPresentation(
                    entry,
                    key === "remote",
                    comboWidget && key === "options",
                  ),
            ],
          ],
    ),
  );
}

/**
 * `crypto.subtle` exists only in secure contexts (HTTPS or localhost), and
 * this app is legitimately served over plain HTTP on LAN/tailnet origins -
 * same deployment reality as uuidv4 above. Fall back to the dependency-free
 * SHA-256 there so schema fetches never die on 'reading digest of undefined'.
 */
export async function sha256Digest(bytes: ArrayBuffer): Promise<string> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (subtle === undefined) return `sha256:${sha256Hex(new Uint8Array(bytes))}`;
  const digest = await subtle.digest("SHA-256", bytes);
  return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Fire-and-forget `POST /api/projects/{projectId}/opened` keepalive beacon.
 * Outlives page unload and intentionally bypasses failure reporting so a
 * navigation race never surfaces an engine error.
 */
export function recordProjectOpened(
  projectId: string,
  options?: {
    readonly baseUrl?: string | undefined;
    readonly fetchFn?: typeof fetch | undefined;
  },
): void {
  const base = (options?.baseUrl ?? "").replace(/\/$/, "");
  void new ProjectsRoutes({ baseUrl: base, fetchFn: options?.fetchFn ?? fetch })
    .opened(projectId)
    .catch(() => undefined);
}

/**
 * Conditional `/api/nodes/provisional` read against `baseUrl`, honoring
 * `If-None-Match` (304 Not Modified) and returning ETag + raw payload.
 */
export async function fetchProvisionalNodesPayload(
  baseUrl: string,
  options?: {
    readonly project?: string | undefined;
    readonly ifNoneMatch?: string | undefined;
    readonly swallowErrors?: boolean | undefined;
    readonly fetchFn?: FetchLike | undefined;
  },
): Promise<
  | { readonly kind: "not-modified"; readonly etag?: string | undefined }
  | { readonly kind: "absent" }
  | {
      readonly kind: "fresh";
      readonly payload: DinksterNodesPayload;
      readonly etag?: string | undefined;
    }
> {
  let response: Response;
  try {
    response = await supervisorApi(baseUrl, options?.fetchFn).home.provisionalNodes({
      project: options?.project,
      ifNoneMatch: options?.ifNoneMatch,
    });
  } catch (error) {
    if (options?.swallowErrors) return { kind: "absent" };
    throw error;
  }
  if (response.status === 404) return { kind: "absent" };
  if (response.status === 304) {
    return {
      kind: "not-modified",
      etag: response.headers.get("etag") ?? options?.ifNoneMatch,
    };
  }
  const etag = response.headers.get("etag") ?? undefined;
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    if (options?.swallowErrors) return { kind: "absent" };
    throw error;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "absent" };
  }
  return {
    kind: "fresh",
    payload: raw as DinksterNodesPayload,
    etag,
  };
}
