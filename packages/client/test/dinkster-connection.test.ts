/**
 * DinksterConnection unit tests: native schema registry from an /api/nodes
 * payload, V1-prompt -> native graph conversion, submit
 * accept/reject mapping, job hydration/replay, WS framing, and native
 * reconciliation.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  DINKSTER_SCHEMA_WIRE_VERSION,
  asConnectionId,
  asNodeId,
  asPortId,
  asPromptId,
  compile,
  canonicalTypeIdOf,
  documentResolver,
  solveGraphTypes,
  solveOccurrenceTypes,
  importLitegraph,
  resolveImportedNodePacks,
  loadDocument,
  type CompileArtifact,
  type Diagnostic,
  type DinksterNodesPayload,
  type ExecutionRef,
  type NormalizedEvent,
  type Prompt,
  type WorkflowDocument,
  typeAtomDisplayLabel,
} from "@dinkster/core";
import {
  buildDinksterRegistry,
  DinksterConnection,
  ExecutionStore,
  IMAGE_DOCUMENT_MEDIA_TYPE,
  hydrateDinksterTerminalExecution,
  PackInstallError,
  promptToDinksterGraph,
  reconcileDinksterExecutions,
  targetsForArtifact,
  UploadRefusal,
  type FetchLike,
  type WebSocketLike,
} from "../src/index.js";
import { uuidv4 } from "../src/dinkster-connection.js";
import {
  requestFailureReason,
  requestFetch,
  subscribeRequestFailures,
} from "../src/request-failure.js";

const coreRoot = join(dirname(fileURLToPath(import.meta.url)), "../../core");
const readJson = (rel: string): unknown =>
  JSON.parse(readFileSync(join(coreRoot, rel), "utf8"));

const concrete = (name: string) => ({ kind: "concrete", types: [name] });
const nodesPayload: DinksterNodesPayload = {
  dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
  nodes: {
    "std.math.add_ints": {
      nodeType: "std.math.add_ints",
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      version: 1,
      displayName: "Add Ints",
      category: "math",
      description: "",
      idempotent: true,
      body: [
        { kind: "input", id: "a", required: true, type: concrete("INT") },
        {
          kind: "input",
          id: "b",
          required: true,
          default: 1,
          type: concrete("INT"),
        },
        { kind: "output", id: "sum", type: concrete("INT") },
      ],
    },
    "test.types": {
      nodeType: "test.types",
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      version: 1,
      displayName: "Types",
      category: "test",
      description: "",
      idempotent: false,
      body: [
        {
          kind: "input",
          id: "either",
          required: true,
          type: { kind: "union", types: ["INT", "FLOAT"] },
        },
        {
          kind: "input",
          id: "anything",
          required: true,
          type: { kind: "wildcard" },
        },
        {
          kind: "input",
          id: "t_in",
          required: true,
          type: { kind: "variable", templateId: "T" },
        },
        {
          kind: "input",
          id: "c_in",
          required: true,
          type: {
            kind: "variable",
            templateId: "C",
            allowed: ["INT", "FLOAT"],
          },
        },
        {
          kind: "input",
          id: "ints",
          required: true,
          type: { kind: "list", element: concrete("INT") },
        },
        {
          kind: "input",
          id: "matrix",
          required: true,
          type: {
            kind: "list",
            element: { kind: "list", element: concrete("INT") },
          },
        },
        {
          kind: "input",
          id: "items",
          required: true,
          type: {
            kind: "list",
            element: { kind: "variable", templateId: "T" },
          },
        },
        {
          kind: "output",
          id: "t_out",
          type: { kind: "variable", templateId: "T" },
        },
      ],
    },
  },
};
const docsPageFixture = JSON.parse(
  readFileSync(new URL("./fixtures/docs-page.json", import.meta.url), "utf8"),
) as unknown;
const currentNodesPayload = (
  dinkster?: Record<string, unknown>,
): DinksterNodesPayload => ({
  ...nodesPayload,
  ...(dinkster === undefined
    ? {}
    : {
        schemaVersion: 1,
        dinkster: { ...dinkster, schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      }),
});
const liveNodesPayload = currentNodesPayload();
const C0 = asConnectionId("c0");
const registry = buildDinksterRegistry(C0, nodesPayload);
const liveRegistry = buildDinksterRegistry(C0, liveNodesPayload);
const ref = (jobId: string): ExecutionRef => ({
  connection: C0,
  prompt: asPromptId(jobId),
});

it("keeps pack type names plain without borrowing storage identity", () => {
  const payload = {
    ...nodesPayload,
    typeOwners: {
      "seg-pack.SEGS": "seg-pack",
      "other-pack.SEGS": "other-pack",
      "absent-pack.SEGS": "absent-pack",
      "seg-pack.Mixed.Case": "seg-pack",
      "wrong-prefix.Name": "seg-pack",
      "unowned.Value": null,
      "comfy.IMAGE": "comfy",
      constructor: null,
    },
    packs: {
      "seg-pack": {
        displayName: "Segments",
        typeStorage: { "unowned.Value": "seg-pack" },
      },
      "other-pack": { displayName: "Other" },
    },
  };
  const first = buildDinksterRegistry(C0, payload);
  const label = (id: string) =>
    typeAtomDisplayLabel(id, first.typeDisplayNames);
  expect(label("seg-pack.SEGS")).toBe("SEGS");
  expect(label("other-pack.SEGS")).toBe("SEGS");
  expect(label("absent-pack.SEGS")).toBe("SEGS");
  expect(label("seg-pack.Mixed.Case")).toBe("Mixed.Case");
  expect(label("wrong-prefix.Name")).toBe("wrong-prefix.Name");
  expect(label("unowned.Value")).toBe("unowned.Value");
  expect(label("not-in-catalog.Name")).toBe("not-in-catalog.Name");
  expect(label("comfy.IMAGE")).toBe("IMAGE");
  expect(label("constructor")).toBe("constructor");
  expect(first.hash).toBe(
    buildDinksterRegistry(C0, { ...payload, typeOwners: {} }).hash,
  );
  const second = buildDinksterRegistry(C0, {
    ...payload,
    packs: { "seg-pack": payload.packs["seg-pack"] },
  });
  expect(typeAtomDisplayLabel("seg-pack.SEGS", second.typeDisplayNames)).toBe(
    "SEGS",
  );
  expect(label("seg-pack.SEGS")).toBe("SEGS");
});

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

it("keeps a refused sibling event open and account refresh under its preparation prefix without restoring authority", async () => {
  const baseUrl = "http://native/api/packs/install/targets/retained";
  const requests: string[] = [];
  const sockets: { url: string; socket: WebSocketLike }[] = [];
  let reconnect: (() => void) | undefined;
  const connection = new DinksterConnection({
    id: C0, baseUrl, clientId: "sibling-draft",
    fetchFn: async (url) => {
      requests.push(url);
      return url === `${baseUrl}/api/account`
        ? jsonResponse(200, { available: true, canStartSignIn: true, signedIn: false, profile: null,
          signInUnavailableReason: null, signIn: { state: "idle" }, principalRevision: "signed-out" })
        : jsonResponse(401, { error: "target-sign-in-required" });
    },
    webSocketFactory: (url) => {
      const socket: WebSocketLike = { binaryType: "", onopen: null, onmessage: null, onclose: null, onerror: null, send() {}, close() {} };
      sockets.push({ url, socket });
      return socket;
    },
    scheduleFn: (fn) => { reconnect = fn; return fn; },
    cancelFn: () => { reconnect = undefined; },
  });
  try {
    connection.connect();
    sockets[0]!.socket.onclose?.({});
    await vi.waitFor(() => expect(requests).toEqual([`${baseUrl}/api/account`]));
    reconnect!();
    expect(sockets.map(({ url }) => url)).toEqual([
      `${baseUrl.replace(/^http/, "ws")}/api/events?clientId=sibling-draft`,
      `${baseUrl.replace(/^http/, "ws")}/api/events?clientId=sibling-draft`,
    ]);
    expect(await connection.api.identity.account()).toMatchObject({ signedIn: false });
    await expect(connection.activeEnvironment()).rejects.toMatchObject({ status: 401 });
    expect(new Set(requests)).toEqual(new Set([`${baseUrl}/api/account`, `${baseUrl}/api/environment`]));
  } finally {
    connection.disconnect();
  }
});

it("retires account caches and the event stream on verified identity changes, never on stale status", async () => {
  const signedOut = {
    available: true,
    canStartSignIn: true,
    signInUnavailableReason: null,
    signedIn: false,
    profile: null,
    signIn: { state: "idle" },
    principalRevision: "local",
  };
  let status = signedOut;
  let delayed: Promise<Response> | undefined;
  let requestSignal: AbortSignal | null | undefined;
  const sockets: WebSocketLike[] = [];
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "http://native",
    clientId: "browser",
    fetchFn: async (url, init) => {
      if (url.includes("/docs/pages/"))
        return new Response(status.principalRevision, {
          headers: { "Content-Type": "text/markdown" },
        });
      if (url.endsWith("/needs")) requestSignal = init?.signal;
      return (
        delayed ??
        jsonResponse(
          200,
          url.endsWith("/needs")
            ? { packs: [], extra: [], unknown: [] }
            : status,
        )
      );
    },
    webSocketFactory: () => {
      const socket: WebSocketLike = {
        binaryType: "",
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send() {},
        close() {},
      };
      sockets.push(socket);
      return socket;
    },
  });
  connection.connect();
  sockets.at(-1)!.onopen?.({});
  await connection.api.identity.account();
  sockets.at(-1)!.onopen?.({});
  const localGeneration = connection.principalGeneration.get();
  await connection.api.identity.account();
  expect(connection.principalGeneration.get()).toBe(localGeneration);
  expect(await connection.fetchDocsPage("test", "digest")).toBe("local");
  const events: NormalizedEvent[] = [];
  connection.onEvent((event) => events.push(event));
  const oldMessage = sockets.at(-1)!.onmessage!;
  const oldValues = connection.values();
  const oldVideo = connection.assetTransport!;
  let finishNeeds!: (value: Response) => void;
  delayed = new Promise((resolve) => {
    finishNeeds = resolve;
  });
  const oldNeeds = connection.projectNeeds("default");
  const needsRefused = expect(oldNeeds).rejects.toMatchObject({
    name: "AbortError",
    message: "Account changed",
  });
  expect(requestSignal?.aborted).toBe(false);
  delayed = undefined;
  status = { ...signedOut, signedIn: true, principalRevision: "verified-a" };
  await connection.api.identity.account();
  expect(requestSignal?.aborted).toBe(true);
  await expect(oldVideo(connection.assetUrl("movie"))).rejects.toMatchObject({
    name: "AbortError",
  });
  finishNeeds(jsonResponse(200, { packs: [], extra: [], unknown: [] }));
  await needsRefused;
  expect(await connection.projectNeeds("default")).toEqual({
    packs: [],
    extra: [],
    unknown: [],
  });
  expect(connection.principalGeneration.get()).toBe(localGeneration + 1);
  expect(await connection.fetchDocsPage("test", "digest")).toBe("verified-a");
  const query = { jobId: "job-local", nodeId: "n1", outputId: "out" };
  expect(await oldValues.peek(query)).toMatchObject({
    available: false,
    reason: "aborted",
  });
  expect(await oldValues.rendition(query, "default")).toMatchObject({
    available: false,
    reason: "aborted",
  });
  sockets.at(-1)!.onopen?.({});
  const message = {
    data: JSON.stringify({
      type: "queue_state",
      queued: 3,
      running: [],
      maxRunningJobs: 1,
      paused: false,
    }),
  };
  oldMessage(message);
  expect(events).toEqual([]);
  sockets.at(-1)!.onmessage?.(message);
  expect(events).toHaveLength(1);

  let release!: (value: Response) => void;
  delayed = new Promise((resolve) => {
    release = resolve;
  });
  const old = connection.api.identity.account();
  const refused = expect(old).rejects.toThrow("Account changed");
  delayed = undefined;
  status = signedOut;
  await connection.api.identity.signOutAccount();
  sockets.at(-1)!.onopen?.({});
  release(
    jsonResponse(200, {
      ...signedOut,
      signedIn: true,
      principalRevision: "verified-a",
    }),
  );
  await refused;
  expect(connection.principalGeneration.get()).toBe(localGeneration + 2);
  status = { ...signedOut, signedIn: true, principalRevision: "verified-b" };
  await connection.api.identity.account();
  expect(connection.principalGeneration.get()).toBe(localGeneration + 3);
  connection.disconnect();
});

it("reads a machine sign-in and its code only through the code route", async () => {
  const base = {
    available: true,
    canStartSignIn: true,
    signInUnavailableReason: null,
    signedIn: false,
    profile: null,
  };
  let status: Record<string, unknown> = {
    ...base,
    signIn: {
      state: "pending",
      machineSignIn: true,
      computerName: "studio-pc",
    },
  };
  const requests: string[] = [];
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "http://native",
    clientId: "browser",
    fetchFn: async (url, init) => {
      requests.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return url.endsWith("/api/account/sign-in/code")
        ? jsonResponse(200, { code: "KQ7M-2XPD" })
        : jsonResponse(200, status);
    },
  });
  expect(await connection.api.identity.account()).toMatchObject({
    signIn: "pending",
    machineSignIn: { computerName: "studio-pc" },
  });
  expect(requests).toEqual(["GET /api/account"]);
  expect(await connection.api.identity.accountSignInCode()).toBe("KQ7M-2XPD");
  expect(requests.at(-1)).toBe("POST /api/account/sign-in/code");
  status = { ...base, signIn: { state: "pending" } };
  expect(await connection.api.identity.account()).not.toHaveProperty(
    "machineSignIn",
  );
  status = {
    ...base,
    signIn: { state: "failed", error: "account-sign-in-expired" },
  };
  expect(await connection.api.identity.account()).toMatchObject({
    signIn: "failed",
    signInError: "account-sign-in-expired",
  });
});

it("answers every overlapping account read with the current status, and aborts only the caller who asked", async () => {
  const signedOut = {
    available: true,
    canStartSignIn: true,
    signInUnavailableReason: null,
    signedIn: false,
    profile: null,
    signIn: { state: "idle" },
  };
  const requests: string[] = [];
  const answers: ((response: Response) => void)[] = [];
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "http://native",
    clientId: "browser",
    fetchFn: (url, init) => {
      requests.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return new Promise((resolve) => answers.push(resolve));
    },
  });
  const identity = connection.api.identity;

  // Overlapping reads share one request; a caller's own abort ends only that caller.
  const leaving = new AbortController();
  const first = identity.account();
  const second = identity.account(leaving.signal);
  const third = identity.account();
  leaving.abort();
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  expect(requests).toEqual(["GET /api/account"]);
  answers.shift()!(jsonResponse(200, signedOut));
  expect(await first).toMatchObject({ signedIn: false, signIn: "idle" });
  expect(await third).toBe(await first);

  // A read that a sign-in start overtakes answers with the status the start accepted.
  const overtaken = identity.account();
  const start = identity.startAccountSignIn();
  expect(requests.slice(1)).toEqual(["GET /api/account", "POST /api/account/sign-in"]);
  answers.shift()!(jsonResponse(200, signedOut));
  answers.shift()!(
    jsonResponse(200, {
      ...signedOut,
      signIn: { state: "pending" },
      authorizationUrl: "https://id.example/authorize",
    }),
  );
  expect(await start).toMatchObject({ signIn: "pending" });
  expect(await overtaken).toMatchObject({ signIn: "pending" });
  expect(await overtaken).not.toHaveProperty("authorizationUrl");
});

it("rejects a progress upload retired by an account change and accepts a new upload", async () => {
  let revision = "local";
  const requests: UploadRequest[] = [];
  class UploadRequest {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    upload = { onprogress: null };
    status = 200;
    responseText = JSON.stringify({
      kind: "media/image",
      asset: {
        digest: `blake3:${"a".repeat(64)}`,
        name: "accepted.png",
        size: 3,
        mediaType: "image/png",
        virtualPath: "mounts/input/accepted.png",
      },
    });
    open() {}
    setRequestHeader() {}
    getResponseHeader() {
      return "application/json";
    }
    send() {
      requests.push(this);
    }
    abort() {
      this.onabort?.();
    }
  }
  vi.stubGlobal("XMLHttpRequest", UploadRequest);
  vi.stubGlobal("fetch", async () =>
    jsonResponse(200, {
      available: true,
      canStartSignIn: true,
      signInUnavailableReason: null,
      signedIn: revision !== "local",
      profile: null,
      signIn: { state: "idle" },
      principalRevision: revision,
    }),
  );
  try {
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "http://native",
      clientId: "browser",
    });
    await connection.api.identity.account();
    const file = new File(["png"], "picked.png", { type: "image/png" });
    const options = {
      scope: "local",
      kind: "media/image" as const,
      name: file.name,
      onProgress: () => undefined,
    };
    const old = connection.uploadMediaAsset(file, options);
    const refused = expect(old).rejects.toThrow("Account changed");
    const late = requests[0]!.onload!;
    revision = "verified-a";
    await connection.api.identity.account();
    late();
    await refused;
    const next = connection.uploadMediaAsset(file, options);
    requests[1]!.onload!();
    expect(await next).toMatchObject({
      name: "accepted.png",
      virtualPath: "mounts/input/accepted.png",
      size: 3,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("decodes and revalidates static registry import metadata without backend credentials or installed schemas", async () => {
  const row = {
    pack: "dinkster-text",
    version: "0.0.1",
    rule: {
      from: "StringLength",
      cases: [
        {
          to: "dinkster.text.string_length",
          inputs: { string: { kind: "copy", input: "string" } },
          outputs: { length: "length" },
        },
      ],
    },
    schema: {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      nodeType: "dinkster.text.string_length",
      body: [
        {
          kind: "input",
          id: "string",
          type: { kind: "concrete", types: ["STRING"] },
        },
        {
          kind: "output",
          id: "length",
          type: { kind: "concrete", types: ["INT"] },
        },
      ],
    },
  };
  const indexRow = (version = "0.0.1") => ({
    from: "StringLength",
    candidates: [{ ...row, version, target: row.schema.nodeType }],
  });
  let payload: unknown = { schemaVersion: 1, items: [indexRow()] };
  let status = 200;
  let etag = '"first"';
  const calls: { url: string; etag: string | null }[] = [];
  const packCalls: string[] = [];
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "/selected",
    clientId: "importer",
    token: "backend-only",
    registryStaticUrl: () => "https://mirror.example/static",
    fetchFn: async (url, init) => {
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      expect(init?.credentials).toBe("omit");
      if (url.endsWith("/schemas.json")) {
        packCalls.push(url);
        return jsonResponse(200, {
          packName: row.pack,
          version: url.includes("/0.0.2/") ? "0.0.2" : "0.0.1",
          schemas: [
            {
              nodeType: row.schema.nodeType,
              schemaWireVersion: DINKSTER_SCHEMA_WIRE_VERSION,
              schema: row.schema,
            },
          ],
        });
      }
      calls.push({
        url,
        etag: new Headers(init?.headers).get("If-None-Match"),
      });
      return new Response(status === 304 ? null : JSON.stringify(payload), {
        status,
        headers: { ETag: etag },
      });
    },
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  const first = await connection.fetchComfyTranslations();
  const imported = importLitegraph(
    {
      nodes: [
        { id: 1, type: "StringLength", widgets_values: ["asymmetric value"] },
      ],
      links: [],
    },
    () => undefined,
    undefined,
    first,
  );
  expect(imported.document!.graphs.g0!.nodes.n1).toMatchObject({
    type: "dinkster.text.string_length",
    values: { string: "asymmetric value" },
  });
  expect(resolveImportedNodePacks(imported.document!, () => undefined)).toEqual(
    [
      expect.objectContaining({
        status: "installable",
        pack: "dinkster-text",
        version: "0.0.1",
      }),
    ],
  );
  status = 304;
  const failures: string[] = [];
  const unsubscribe = subscribeRequestFailures((failure) =>
    failures.push(failure.message),
  );
  try {
    expect(await connection.fetchComfyTranslations()).toEqual(first);
    expect(failures).toEqual([]);
    const missing = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "importer",
      fetchFn: async () => new Response(null, { status: 404 }),
      webSocketFactory: () => ({}) as WebSocketLike,
    });
    expect(await missing.fetchJob("evicted")).toBeUndefined();
    expect(failures).toEqual([]);
    await requestFetch(async () => new Response(null, { status: 500 }))(
      "/api/jobs/importer/broken",
    );
    expect(failures).toEqual(["GET /api/jobs/importer/broken failed: 500"]);
  } finally {
    unsubscribe();
  }
  status = 200;
  etag = '"second"';
  payload = { schemaVersion: 1, items: [indexRow("0.0.2")] };
  expect((await connection.fetchComfyTranslations())[0]!.version).toBe("0.0.2");
  payload = { schemaVersion: 1, items: [indexRow(), indexRow()] };
  etag = '"invalid"';
  await expect(connection.fetchComfyTranslations()).rejects.toThrow(
    "Ambiguous",
  );
  status = 304;
  etag = '"second"';
  expect((await connection.fetchComfyTranslations())[0]!.version).toBe("0.0.2");
  expect(calls.map((call) => call.etag)).toEqual([
    null,
    '"first"',
    '"first"',
    '"second"',
    '"second"',
  ]);
  expect(
    calls.every(
      (call) =>
        call.url === "https://mirror.example/static/replacements/index.json",
    ),
  ).toBe(true);
  expect(packCalls).toEqual([
    "https://mirror.example/static/packs/dinkster-text/0.0.1/schemas.json",
    "https://mirror.example/static/packs/dinkster-text/0.0.2/schemas.json",
  ]);
  payload = {
    schemaVersion: 1,
    items: [
      {
        from: "DiscoveredAlias",
        candidates: [
          { ...row, target: row.schema.nodeType },
          { ...row, target: row.schema.nodeType },
        ],
      },
    ],
  };
  status = 200;
  etag = '"third"';
  const ambiguous = importLitegraph(
    {
      nodes: [
        { id: 1, type: "DiscoveredAlias", widgets_values: ["raw ambiguous"] },
      ],
      links: [],
    },
    () => undefined,
    undefined,
    await connection.fetchComfyTranslations(),
  );
  expect(ambiguous.document!.graphs.g0!.nodes.n1!.type).toBe("DiscoveredAlias");
  expect(
    ambiguous.document!.graphs.g0!.nodes.n1!.ext!["importer.rawWidgetValues"],
  ).toEqual(["raw ambiguous"]);
  expect(
    ambiguous.diagnostics.some(
      (entry) => entry.code === "import.translation.ambiguous",
    ),
  ).toBe(true);
  payload = {
    schemaVersion: 1,
    items: [
      {
        from: "DiscoveredAlias",
        candidates: [{ ...row, target: row.schema.nodeType }],
      },
    ],
  };
  etag = '"fourth"';
  const alias = importLitegraph(
    {
      nodes: [
        { id: 1, type: "DiscoveredAlias", widgets_values: ["alias value"] },
      ],
      links: [],
    },
    () => undefined,
    undefined,
    await connection.fetchComfyTranslations(),
  );
  expect(alias.document!.graphs.g0!.nodes.n1).toMatchObject({
    type: row.schema.nodeType,
    values: { string: "alias value" },
  });

  for (const apply of ["automatic", "fix"] as const) {
    const rule = {
      kind: "join",
      from: "OldDebug",
      apply,
      joins: [],
      sourceBody: [
        {
          kind: "input",
          id: "tag",
          type: { kind: "concrete", types: ["STRING"] },
          required: true,
          default: "",
          widget: { type: "STRING", multiline: false },
        },
      ],
    };
    payload = {
      schemaVersion: 1,
      items: [
        {
          from: "SavedDebugAlias",
          candidates: [
            {
              pack: row.pack,
              version: row.version,
              target: row.schema.nodeType,
              rule,
            },
          ],
        },
      ],
    };
    etag = `"debug-${apply}"`;
    const imported = importLitegraph(
      {
        nodes: [
          { id: 1, type: "SavedDebugAlias", widgets_values: ["keep this tag"] },
        ],
        links: [],
      },
      () => undefined,
      undefined,
      await connection.fetchComfyTranslations(),
    );
    if (apply === "automatic") {
      expect(imported.document!.graphs.g0!.nodes.n1).toBeUndefined();
      expect(imported.diagnostics).toContainEqual(
        expect.objectContaining({ code: "import.join.removed" }),
      );
    } else {
      expect(imported.document!.graphs.g0!.nodes.n1).toMatchObject({
        type: "SavedDebugAlias",
        values: { tag: "keep this tag" },
        ext: { "importer.joinRule": { ...rule, from: "SavedDebugAlias" } },
      });
    }
  }
});

it("retains the newer import catalog when an older refresh completes last", async () => {
  const snapshot = (version: string) => ({
    schemaVersion: 1,
    items: [
      {
        from: "StringLength",
        candidates: [
          {
            pack: "dinkster-text",
            version,
            target: "dinkster.text.string_length",
            rule: {
              from: "StringLength",
              cases: [
                { to: "dinkster.text.string_length", inputs: {}, outputs: {} },
              ],
            },
          },
        ],
      },
    ],
  });
  let releaseOlder!: (response: Response) => void;
  const etags: (string | null)[] = [];
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "/selected",
    clientId: "importer",
    registryStaticUrl: () => "https://mirror.example/static",
    fetchFn: async (url, init) => {
      if (url.endsWith("/schemas.json"))
        return jsonResponse(200, {
          packName: "dinkster-text",
          version: url.includes("/0.0.2/") ? "0.0.2" : "0.0.1",
          schemas: [
            {
              nodeType: "dinkster.text.string_length",
              schemaWireVersion: DINKSTER_SCHEMA_WIRE_VERSION,
              schema: { schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, body: [] },
            },
          ],
        });
      etags.push(new Headers(init?.headers).get("If-None-Match"));
      if (etags.length === 1)
        return new Promise<Response>((resolve) => {
          releaseOlder = resolve;
        });
      if (etags.length === 2)
        return new Response(JSON.stringify(snapshot("0.0.2")), {
          headers: { ETag: '"newer"' },
        });
      return new Response(null, { status: 304 });
    },
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  const older = connection.fetchComfyTranslations();
  const newer = await connection.fetchComfyTranslations();
  expect(newer[0]!.version).toBe("0.0.2");
  releaseOlder(
    new Response(JSON.stringify(snapshot("0.0.1")), {
      headers: { ETag: '"older"' },
    }),
  );
  expect((await older)[0]!.version).toBe("0.0.1");
  expect((await connection.fetchComfyTranslations())[0]!.version).toBe("0.0.2");
  expect(etags).toEqual([null, null, '"newer"']);
});

const packSelection = { project: 'film', revision: 7, scope: 'every-project' as const };
const packApproval = { preparation: 'preparation-1', confirmation: 'token', scope: 'every-project' as const };
const packCompletion = { current: 3 };

function preparedReview(result: unknown) {
  return {
    preparation: "preparation-1",
    state: "ready",
    progress: {
      stage: "retaining-review",
      completed: 1,
      total: 1,
    },
    result: typeof result === 'object' && result !== null && !Array.isArray(result)
      ? { scope: 'every-project', ...result } : result,
  };
}

it.each([
  { format: "dinkster.plan/1", base: null },
  {
    format: "desktop.project-software/1",
    retained: { engine: "sealed", constraints: ["cpu"] },
  },
  { format: "dinkster.project-pack-plan/1", packChanges: null },
  { format: "dinkster.project-pack-plan/1", packChanges: [] },
  {
    format: "dinkster.project-pack-plan/1",
    packChanges: [
      {
        pack: "image",
        kind: "changed",
        sourceChanged: true,
        dependenciesChanged: false,
      },
      {
        pack: "shared",
        kind: "changed",
        sourceChanged: false,
        dependenciesChanged: true,
      },
      {
        pack: "old",
        kind: "removed",
        sourceChanged: true,
        dependenciesChanged: false,
      },
      {
        pack: "new",
        kind: "added",
        sourceChanged: true,
        dependenciesChanged: true,
      },
    ],
  },
])(
  "plans exact project pack selections and observes the retained completion",
  async (hostPlan) => {
    const plan = {
      confirmation: "opaque-review-token",
      plan: hostPlan,
      review: "Install sampling 2.1 and image 3.2",
      expiresInSeconds: 900,
    };
    const calls: { url: string; body: unknown }[] = [];
    const fetchFn: FetchLike = async (url, init) => {
      calls.push({ url, body: JSON.parse(init!.body as string) });
      return jsonResponse(
        200,
        url.endsWith("/prepare")
          ? preparedReview(plan)
          : { preparation: 'preparation-1', state: 'applied', progress: null,
            result: { ...packCompletion, status: 'applied', plan: [], engines: [] } },
      );
    };
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/selected",
      clientId: "installer",
      fetchFn,
      webSocketFactory: () => ({}) as WebSocketLike,
    });
    const reviewed = await connection.api.packs.planInstall([
      { pack: "sampling", version: "2.1" },
      { pack: "image", version: "3.2" },
    ], packSelection);
    expect(reviewed).toEqual({ ...plan, preparation: 'preparation-1', scope: 'every-project' });
    expect(calls).toEqual([
      {
        url: "/selected/api/packs/install/prepare",
        body: {
          packs: [
            { pack: "sampling", version: "2.1" },
            { pack: "image", version: "3.2" },
          ],
          ...packSelection,
        },
      },
    ]);
    expect(await connection.api.packs.apply(reviewed)).toEqual(packCompletion);
    expect(calls[1]).toEqual({
      url: "/selected/api/packs/install/apply",
      body: { preparation: 'preparation-1', confirmation: "opaque-review-token", scope: 'every-project' },
    });
  },
);

it('looks up a node without selecting a provider and refuses ambiguous response identities', async () => {
  const providers = [{ pack: 'legacy', version: '9.0' }, { pack: 'current', version: '1.0' }];
  let body: unknown = { nodeType: 'models.load', providers };
  let status = 200;
  const calls: { url: string; body: unknown }[] = [];
  const connection = new DinksterConnection({
    id: C0, baseUrl: '/selected', clientId: 'installer',
    fetchFn: async (url, init) => {
      calls.push({ url, body: JSON.parse(init!.body as string) });
      return jsonResponse(status, body);
    },
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  expect(await connection.api.packs.providers('models.load')).toEqual(providers);
  expect(calls).toEqual([{ url: '/selected/api/packs/install/providers', body: { nodeType: 'models.load' } }]);
  for (body of [{ nodeType: 'other', providers }, { nodeType: 'models.load', providers: null },
    ...[[providers[0], providers[0]], [{ pack: 'current', version: null }], [{ pack: '', version: '1.0' }]]
      .map(providers => ({ nodeType: 'models.load', providers }))])
    await expect(connection.api.packs.providers('models.load')).rejects.toThrow(/provider/);
  body = { nodeType: 'models.load', providers: [] };
  expect(await connection.api.packs.providers('models.load')).toEqual([]);
  status = 503;
  await expect(connection.api.packs.providers('models.load')).rejects.toMatchObject({ status: 503 });
  expect(calls.every(({ url }) => url.endsWith('/providers'))).toBe(true);
});

it('keeps workflow pack requests unpinned but binds review to the selected catalog sources', async () => {
  const requested = [{ pack: 'image', version: null }, { pack: 'sampling', version: '2.1' }];
  const selected = [{ pack: 'image', version: '3.2' }, { pack: 'sampling', version: '2.1' }];
  let sources: unknown = { packs: selected };
  const calls: { url: string; body: unknown }[] = [];
  const connection = new DinksterConnection({
    id: C0, baseUrl: '/selected', clientId: 'installer',
    fetchFn: async (url, init) => {
      calls.push({ url, body: JSON.parse(init!.body as string) });
      return jsonResponse(200, url.endsWith('/cancel')
        ? { preparation: 'preparation-1', state: 'cancelled', progress: null }
        : preparedReview({ confirmation: 'opaque', plan: { format: 'dinkster.project-pack-plan/1', sources }, review: 'Trusted selections', expiresInSeconds: 900 }));
    },
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  const review = await connection.api.packs.planInstall(requested, packSelection);
  expect(calls[0]).toEqual({ url: '/selected/api/packs/install/prepare', body: { packs: requested, ...packSelection } });
  expect(review.plan.sources?.packs).toEqual(selected);
  for (sources of [undefined, { packs: [selected[1]] }, { packs: [...selected, selected[0]] },
    ...[null, '', '   '].map(version => ({ packs: [{ pack: 'image', version }, selected[1]] })),
    { packs: [selected[0], { pack: 'sampling', version: '2.2' }] }]) {
    await expect(connection.api.packs.planInstall(requested, packSelection)).rejects.toThrow(/selection/);
  }
  sources = { packs: [...selected, { pack: 'local-provider', version: null }] };
  expect((await connection.api.packs.planInstall(requested, packSelection)).plan.sources).toEqual(sources);
  expect(calls.some(({ url }) => url.endsWith('/apply'))).toBe(false);
});

it.each(["every-project", "only-project"] as const)(
  "retains explicit %s consent and recovers a lost Apply acknowledgement without replay",
  async (scope) => {
    const packs = [{ pack: "image", version: "3.2" }];
    const completion = scope === 'every-project' ? packCompletion : {
      ...packCompletion, preferredEnvironmentId: 'candidate', destination: '/host/retained-sibling',
      environment: { id: 'candidate', snapshot: '3' },
      project: { id: 'film', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film',
        created: '2026-01-01T00:00:00Z', revision: 7, deleted: false,
        environment: { id: 'last-run', lastSnapshot: '1', lastRunAt: '2026-01-01T00:00:00Z' } },
    };
    const plan = {
      scope,
      confirmation: "retained-scope-token",
      plan: { format: "dinkster.project-pack-plan/1" },
      review: "Reviewed project scope",
      expiresInSeconds: 900,
    };
    const calls: { action: string; body: unknown }[] = [];
    let applying = false;
    let unavailable = true;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/selected",
      clientId: "installer",
      fetchFn: async (url, init) => {
        const action = url.split("/install/")[1]!;
        calls.push({ action, body: JSON.parse(init!.body as string) });
        if (action === "prepare")
          return jsonResponse(202, {
            preparation: "preparation-1",
            state: "preparing",
            progress: {
              stage: "resolving",
              completed: 0,
              total: 1,
            },
          });
        if (action === "preparation/status")
          if (!applying) return jsonResponse(200, preparedReview(plan));
          else if (unavailable) { unavailable = false; return jsonResponse(503, { error: 'replacing' }); }
          else return jsonResponse(200, { preparation: 'preparation-1', state: 'applied', progress: null,
            result: { ...completion, status: 'applied', plan: [], engines: [] } });
        applying = true;
        throw new TypeError('Acknowledgement lost');
      },
      webSocketFactory: () => ({}) as WebSocketLike,
    });
    const reviewed = await connection.api.packs.planInstall(
      packs,
      { ...packSelection, scope },
    );
    expect(reviewed).toEqual({ ...plan, preparation: 'preparation-1' });
    expect(await connection.api.packs.apply(reviewed)).toEqual(completion);
    expect(calls).toEqual([
      { action: "prepare", body: { packs, ...packSelection, scope } },
      { action: "preparation/status", body: { preparation: "preparation-1" } },
      { action: "apply", body: { preparation: 'preparation-1', confirmation: "retained-scope-token", scope } },
      { action: "preparation/status", body: { preparation: "preparation-1" } },
      { action: "preparation/status", body: { preparation: "preparation-1" } },
    ]);
  },
);

it('does not treat a refused status read as a refused Apply after the job was accepted', async () => {
  const calls: string[] = [];
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: '/selected',
    clientId: 'installer',
    fetchFn: async (url) => {
      calls.push(url);
      return url.endsWith('/apply')
        ? jsonResponse(202, { preparation: 'preparation-1', state: 'applying', progress: null })
        : jsonResponse(403, { error: 'access-denied' });
    },
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  const failure = await connection.api.packs.apply(packApproval).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(PackInstallError);
  expect(failure).toHaveProperty('message', expect.stringContaining('Do not install again'));
  expect(calls).toEqual(['/selected/api/packs/install/apply', '/selected/api/packs/install/preparation/status']);
});

it.each(['available', 'wrong-path', 'wrong-project', 'failed'] as const)('retains the original job through an unanswered reconnect and checks its target: %s', async (scenario) => {
  const calls: string[] = [];
  const target = { state: 'available', basePath: scenario === 'wrong-path' ? 'https://other.test/target' : '/api/packs/install/targets/preparation-1',
    project: scenario === 'wrong-project' ? 'other' : 'film', installationId: 'b'.repeat(32), engine: 'main', instance: 'target-engine', authentication: 'target-required' };
  const connection = new DinksterConnection({ id: C0, baseUrl: '/source', clientId: 'installer',
    fetchFn: async (url, init) => {
      calls.push(url);
      expect(JSON.parse(String(init?.body))).toEqual({ preparation: 'preparation-1' });
      if (url.endsWith('/reconnect')) throw new TypeError('acknowledgement lost');
      return jsonResponse(200, { preparation: 'preparation-1', state: 'applied', reconnect: scenario === 'failed' ? { state: 'failed', project: 'film' } : target });
    }, webSocketFactory: () => ({}) as WebSocketLike });
  if (scenario === 'available') await expect(connection.api.packs.reconnectTarget('preparation-1', 'film')).resolves.toEqual(target);
  else await expect(connection.api.packs.reconnectTarget('preparation-1', 'film')).rejects.toThrow();
  expect(calls).toEqual(['/source/api/packs/install/preparation/reconnect', '/source/api/packs/install/preparation/status']);
});

it.each([
  {},
  "unknown",
  [null],
  [
    {
      pack: "",
      kind: "added",
      sourceChanged: true,
      dependenciesChanged: false,
    },
  ],
  [
    {
      pack: "image",
      kind: "unchanged",
      sourceChanged: false,
      dependenciesChanged: false,
    },
  ],
  [
    {
      pack: "image",
      kind: ["changed"],
      sourceChanged: true,
      dependenciesChanged: false,
    },
  ],
  [{ pack: "image", kind: "changed", sourceChanged: true }],
  [
    {
      pack: "image",
      kind: "changed",
      sourceChanged: "true",
      dependenciesChanged: false,
    },
  ],
  Array(2).fill({
    pack: "image",
    kind: "changed",
    sourceChanged: true,
    dependenciesChanged: false,
  }),
])(
  "refuses malformed retained impact rather than claiming no affected projects: %j",
  async (packChanges) => {
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/selected",
      clientId: "installer",
      fetchFn: async () =>
        jsonResponse(
          200,
          preparedReview({
            confirmation: "token",
            plan: { format: "dinkster.project-pack-plan/1", packChanges },
            review: "Review",
            expiresInSeconds: 900,
          }),
        ),
      webSocketFactory: () => ({}) as WebSocketLike,
    });
    await expect(
      connection.api.packs.planInstall([{ pack: "image", version: "3.2" }], packSelection),
    ).rejects.toThrow("Malformed pack installation impact");
  },
);

it("refuses terminal-only installation commands instead of treating them as managed consent", async () => {
  const plan = {
    plan: { format: "dinkster.project-pack-plan/1" },
    review: "Install on the backend host",
    commands: [
      "dinkster-env --root /project packs-plan image@3.2 --output /tmp/review",
      "dinkster-env --root /project packs-apply --input /tmp/review --approval sha256:example",
    ],
    expiresInSeconds: 900,
  };
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "/selected",
    clientId: "installer",
    fetchFn: async () => jsonResponse(200, preparedReview(plan)),
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  await expect(
    connection.api.packs.planInstall([{ pack: "image", version: "3.2" }], packSelection),
  ).rejects.toThrow('Malformed');
});

it.each([404, 409, 422])(
  "preserves structured installation failures without retries: HTTP %s",
  async (status) => {
    let requests = 0;
    const body = {
      error: "activation-failed",
      message: "Old live surface retained",
      generation: 4,
      activation: { failed: { image: "worker failed" } },
    };
    const fetchFn: FetchLike = async () => {
      requests++;
      return jsonResponse(status, body);
    };
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/selected",
      clientId: "installer",
      fetchFn,
      webSocketFactory: () => ({}) as WebSocketLike,
    });
    for (const request of [
      () => connection.api.packs.planInstall([{ pack: "image", version: "1" }], packSelection),
      () => connection.api.packs.apply(packApproval),
    ]) {
      await expect(request()).rejects.toMatchObject({
        status,
        body,
        message: body.message,
      });
    }
    expect(requests).toBe(2);
    await expect(connection.api.packs.apply(packApproval)).rejects.toBeInstanceOf(
      PackInstallError,
    );
  },
);

it("rejects malformed installation reviews and incomplete scoped completion instead of reporting installed", async () => {
  let response: unknown;
  const fetchFn: FetchLike = async (url) =>
    jsonResponse(
      200,
      url.endsWith("/prepare") ? preparedReview(response) : response,
    );
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "/selected",
    clientId: "installer",
    fetchFn,
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  const plan = {
    confirmation: "token",
    plan: { format: "dinkster.plan/1" },
    review: "Review",
    expiresInSeconds: 900,
  };
  const terminal = {
    ...plan,
    confirmation: undefined,
    commands: ["run command"],
  };
  for (const invalid of [
    null,
    [],
    { ...plan, confirmation: "" },
    { ...plan, plan: [] },
    { ...terminal, commands: [] },
    { ...terminal, commands: [""] },
    { ...terminal, commands: [4] },
    { ...terminal, confirmation: "mixed-authority" },
    { ...terminal, commands: "run command" },
    { ...plan, plan: null },
    { ...plan, review: 4 },
    { ...plan, expiresInSeconds: 0 },
  ]) {
    response = invalid;
    await expect(
      connection.api.packs.planInstall([{ pack: "image", version: "1" }], packSelection),
    ).rejects.toThrow("Malformed");
  }
  const completion = {
    current: 3, status: 'applied', plan: [], engines: [],
    preferredEnvironmentId: 'candidate', destination: '/host/retained-sibling',
    environment: { id: 'candidate', snapshot: '3' },
    project: { id: 'film', name: 'Film', created: '2026-01-01T00:00:00Z', revision: 7, deleted: false },
  };
  for (const invalid of [
    null,
    { ...completion, current: 0 },
    { ...completion, status: 'failed' },
    { ...completion, project: undefined },
    { ...completion, preferredEnvironmentId: 'another' },
    { ...completion, environment: { id: 'candidate', snapshot: '2' } },
    { ...completion, destination: undefined },
  ]) {
    response = { preparation: 'preparation-1', state: 'applied', progress: null, result: invalid };
    await expect(connection.api.packs.apply({ ...packApproval, scope: 'only-project' })).rejects.toThrow(
      "Malformed",
    );
  }
});

it("bounds install planning and forwards cancellation without retrying apply", async () => {
  vi.useFakeTimers();
  try {
    const signals: AbortSignal[] = [];
    const fetchFn: FetchLike = async (_url, init) => {
      const signal = init!.signal as AbortSignal;
      signals.push(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled")), {
          once: true,
        }),
      );
    };
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/selected",
      clientId: "installer",
      fetchFn,
      webSocketFactory: () => ({}) as WebSocketLike,
    });
    const planning = expect(
      connection.api.packs.planInstall([{ pack: "image", version: "1" }], packSelection),
    ).rejects.toThrow("could not be acknowledged");
    await vi.advanceTimersByTimeAsync(30_000);
    await planning;
    expect(signals[0]!.aborted).toBe(true);
    const controller = new AbortController();
    const applying = expect(
      connection.api.packs.apply(packApproval, controller.signal),
    ).rejects.toThrow("aborted");
    controller.abort();
    await applying;
    expect(signals[1]!.aborted).toBe(true);
    expect(signals).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels a late preparation acknowledgement after the caller stops waiting", async () => {
  let acknowledge!: (response: Response) => void;
  const calls: { url: string; body: unknown }[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init!.body as string) });
    if (url.endsWith("/prepare"))
      return new Promise((resolve) => {
        acknowledge = resolve;
      });
    return jsonResponse(200, { state: "cancelled" });
  };
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "/selected",
    clientId: "installer",
    fetchFn,
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  const controller = new AbortController();
  const stopped = expect(
    connection.api.packs.planInstall(
      [{ pack: "image", version: "1" }],
      { ...packSelection, scope: 'only-project' },
      controller.signal,
    ),
  ).rejects.toThrow("Aborted");
  controller.abort(new Error("Aborted"));
  await stopped;
  acknowledge(
    jsonResponse(202, { preparation: "late-preparation", state: "preparing" }),
  );
  await vi.waitFor(() =>
    expect(calls).toEqual([
      {
        url: "/selected/api/packs/install/prepare",
        body: {
          packs: [{ pack: "image", version: "1" }],
          project: 'film', revision: 7,
          scope: "only-project",
        },
      },
      {
        url: "/selected/api/packs/install/preparation/cancel",
        body: { preparation: "late-preparation" },
      },
    ]),
  );
});

it("reads live source selections from the editing connection and rejects malformed options", async () => {
  let payload: unknown = {
    kind: "model/vae",
    options: [
      { name: "vendor/vae.safetensors", shape: "file" },
      { name: "taesd", shape: "pair" },
      { name: "pixel_space", shape: "literal" },
    ],
  };
  const fetchFn = vi.fn<FetchLike>(async () => jsonResponse(200, payload));
  const connection = new DinksterConnection({
    id: C0,
    baseUrl: "/native",
    clientId: "selection",
    fetchFn,
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  expect(await connection.listAssetSelections("model/vae")).toEqual(
    (payload as { options: unknown }).options,
  );
  expect(fetchFn.mock.calls[0]?.[0]).toBe(
    "/native/api/assets/selections?kind=model%2Fvae",
  );
  const projectConnection = new DinksterConnection({
    id: C0,
    baseUrl: "/native",
    clientId: "project-selection",
    project: "connection-project",
    fetchFn,
    webSocketFactory: () => ({}) as WebSocketLike,
  });
  await projectConnection.listAssetSelections("model/vae");
  expect(
    new URL(
      String(fetchFn.mock.calls.at(-1)?.[0]),
      "http://native",
    ).searchParams.get("project"),
  ).toBe("connection-project");
  await projectConnection.listAssetSelections(
    "model/vae",
    undefined,
    "editing-project",
  );
  expect(
    new URL(
      String(fetchFn.mock.calls.at(-1)?.[0]),
      "http://native",
    ).searchParams.get("project"),
  ).toBe("editing-project");
  payload = {
    kind: "directory/input",
    options: [{ name: "train/set", shape: "directory" }],
  };
  expect(await connection.listAssetSelections("directory/input")).toEqual([
    { name: "train/set", shape: "directory" },
  ]);
  for (const invalid of [
    { kind: "model/vae", options: [{ name: "a", shape: "directory" }] },
    {
      kind: "model/vae",
      options: [{ name: "a", shape: "file", path: "/host/private" }],
    },
    {
      kind: "model/vae",
      options: [
        { name: "a", shape: "file" },
        { name: "a", shape: "pair" },
      ],
    },
    { kind: "model/vae", options: [{ name: "", shape: "literal" }] },
    { kind: "directory/input", options: [] },
    { kind: "model/vae", options: [], root: "/host/private" },
  ]) {
    payload = invalid;
    await expect(connection.listAssetSelections("model/vae")).rejects.toThrow(
      "Malformed",
    );
  }
  await expect(connection.listAssetSelections("model/*")).rejects.toThrow(
    "Unsupported",
  );
});

async function snapshotFixture(
  id: string,
): Promise<{ body: string; digest: string }> {
  const body = JSON.stringify({
    format: "dinkster.extension-snapshot",
    version: 1,
    frontendApi: "1.0.0",
    extensions: [
      {
        id,
        version: "1.0.0",
        packageDigest: `sha256:${"a".repeat(64)}`,
        contributionIds: [],
        selectorResolutions: [],
        serviceProviders: [],
        capabilities: [],
        behaviorConfiguration: [],
        events: [{ name: `${id}.observed`, payload: { value: "integer" } }],
      },
    ],
  });
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body),
  );
  return {
    body,
    digest: `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
  };
}

describe("model provider credentials", () => {
  it("keeps secrets out of returned status and errors and scopes every operation to the chosen engine", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    let payload: unknown = { provider: "huggingface", configured: false };
    let status = 200;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        expect(init?.redirect).toBe("error");
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: init?.body
            ? (JSON.parse(String(init.body)) as unknown)
            : undefined,
        });
        return jsonResponse(status, payload);
      },
    });
    expect(await connection.api.models.providerCredentials()).toEqual(payload);
    payload = {
      provider: "huggingface",
      configured: true,
      token: "private-canary",
    };
    expect(await connection.api.models.saveProviderCredentials("private-canary")).toEqual({
      provider: "huggingface",
      configured: true,
    });
    expect(calls.at(-1)).toEqual({
      url: "/engine/api/models/providers/huggingface?scope=local",
      method: "PUT",
      body: { token: "private-canary" },
    });
    payload = {
      method: "device",
      flowId: "owned / flow",
      status: "pending",
      verificationUri: "https://hf.co/oauth/device",
      userCode: "CODE",
      interval: 5,
      expiresIn: 60,
    };
    expect(await connection.api.models.startProviderSignIn("device")).toMatchObject({
      flowId: "owned / flow",
      userCode: "CODE",
      verificationUri: "https://hf.co/oauth/device",
    });
    for (const verificationUri of [
      "http://hf.co/oauth/device",
      "https://hf.co.evil.example/device",
      "https://hf.co:444/device",
      "https://user@hf.co/device",
    ]) {
      payload = {
        method: "device",
        flowId: "owned",
        verificationUri,
        userCode: "CODE",
        interval: 5,
        expiresIn: 60,
      };
      await expect(
        connection.api.models.startProviderSignIn("device"),
      ).rejects.toThrow("Invalid provider URL");
    }
    payload = {
      method: "pkce",
      flowId: "owned",
      authorizationUrl: "https://hf.co/oauth/authorize",
    };
    await expect(connection.api.models.startProviderSignIn("pkce")).rejects.toThrow(
      "Invalid provider URL",
    );
    payload = { status: "pending", interval: 7 };
    expect(await connection.api.models.pollProviderSignIn("owned / flow")).toEqual(
      payload,
    );
    expect(calls.at(-1)?.url).toBe(
      "/engine/api/models/providers/huggingface/sign-in/owned%20%2F%20flow?scope=local",
    );
    payload = { status: "cancelled" };
    await connection.api.models.cancelProviderSignIn("owned / flow");
    expect(calls.at(-1)?.method).toBe("DELETE");
    status = 409;
    payload = { error: "provider-sign-in-refused", message: "private-canary" };
    await expect(
      connection.api.models.saveProviderCredentials("private-canary"),
    ).rejects.toMatchObject({ status: 409, serverMessage: undefined });
    await expect(
      connection.api.models.saveProviderCredentials("private-canary"),
    ).rejects.not.toThrow("private-canary");
    status = 200;
    payload = {
      method: "pkce",
      flowId: "bad",
      authorizationUrl: "https://example.com/oauth/authorize",
    };
    await expect(connection.api.models.startProviderSignIn("pkce")).rejects.toThrow(
      "Invalid provider URL",
    );
  });

  it("returns credential and provider-grant refusals without treating either as download consent", async () => {
    let error = "credential-required";
    let provider = "huggingface";
    let source =
      "https://huggingface.co/example/gated/resolve/main/gated.safetensors";
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () =>
        jsonResponse(409, {
          error,
          message: "The selected source is unavailable.",
          provider,
          source,
          requirementId: "opaque",
          token: "private-canary",
        }),
    });
    expect(
      await connection.api.models.planDownload({
        name: "gated.safetensors",
        kind: "model/checkpoint",
      }),
    ).toEqual({ status: "credential-required", provider, source });
    error = "provider-grant-required";
    expect(
      await connection.api.models.planDownload({
        name: "gated.safetensors",
        kind: "model/checkpoint",
      }),
    ).toEqual({ status: "provider-grant-required", provider, source });
    error = "civitai-access-required";
    provider = "civitai";
    source = "https://civitai.com/models/123";
    expect(
      await connection.api.models.planDownload({
        name: "gated.safetensors",
        kind: "model/checkpoint",
      }),
    ).toEqual({ status: "civitai-access-required", provider, source });
    provider = "untrusted-host";
    await expect(
      connection.api.models.planDownload({
        name: "gated.safetensors",
        kind: "model/checkpoint",
      }),
    ).rejects.toThrow("Malformed model download provider");
    error = "model-source-unavailable";
    await expect(
      connection.api.models.planDownload({
        name: "gated.safetensors",
        kind: "model/checkpoint",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "model-source-unavailable",
      serverMessage: "The selected source is unavailable.",
    });
  });
});

describe("model download planning and owned jobs", () => {
  const selected = {
    name: "renamed-source.safetensors",
    kind: "model/vae",
    project: "work / client",
    provider: "huggingface",
    source: `https://huggingface.co/org/repo/resolve/${"b".repeat(40)}/file.safetensors`,
    repo: "org/repo",
    revision: "b".repeat(40),
    file: "file.safetensors",
    sha256: "c".repeat(64),
    size: 1031,
    license: "apache-2.0",
    destination: "/models/vae/file.safetensors",
    mount: "studio-vae",
  };
  const active = {
    ...selected,
    jobId: "owned / job",
    status: "downloading",
    received: 307,
  };

  it("reads ordered model presence in bounded project-local batches without planning", async () => {
    const requested = Array.from({ length: 257 }, (_, index) => ({
      name: `model-${index}.safetensors`,
      kind: "model/vae",
    }));
    const statuses = [
      { status: "local" },
      { status: "model-hidden" },
      { status: "folder-disabled", disabledLocations: ["studio", "archive"] },
      { status: "duplicate" },
      { status: "missing", plannable: true },
      { status: "missing", plannable: false },
    ];
    const responses = requested.map((requirement, index) => ({
      ...requirement,
      ...statuses[index % statuses.length],
    }));
    const batches: unknown[] = [];
    let offset = 0;
    const controller = new AbortController();
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      project: "studio",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        expect(url).toBe("/engine/api/models/presence");
        expect(init?.method).toBe("POST");
        expect(init?.signal).toBe(controller.signal);
        expect(init?.cache).toBe("no-store");
        const body = JSON.parse(String(init?.body)) as { models: unknown[] };
        batches.push(body);
        const rows = responses.slice(offset, offset + body.models.length);
        offset += body.models.length;
        return jsonResponse(200, { models: rows });
      },
    });
    expect(
      await connection.api.models.modelPresence(requested, controller.signal),
    ).toEqual(responses);
    expect(batches).toEqual([
      { project: "studio", scope: "local", models: requested.slice(0, 256) },
      { project: "studio", scope: "local", models: requested.slice(256) },
    ]);
    expect(await connection.api.models.modelPresence([])).toEqual([]);
    expect(batches).toHaveLength(2);
  });

  it("rejects incomplete, mismatched and malformed presence rather than inventing a missing model", async () => {
    const requirement = {
      name: "missing.safetensors",
      kind: "model/checkpoint",
    };
    let payload: unknown;
    let status = 200;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () => jsonResponse(status, payload),
    });
    for (payload of [
      null,
      { models: [] },
      { models: [{ ...requirement, name: "other", status: "local" }] },
      { models: [{ ...requirement, kind: "model/vae", status: "local" }] },
      { models: [{ ...requirement, status: "missing" }] },
      {
        models: [
          { ...requirement, status: "folder-disabled", disabledLocations: [3] },
        ],
      },
      { models: [{ ...requirement, status: "consent-required" }] },
    ]) {
      await expect(
        connection.api.models.modelPresence([requirement]),
      ).rejects.toThrow();
    }
    status = 403;
    await expect(connection.api.models.modelPresence([requirement])).rejects.toThrow(
      "POST /api/models/presence failed: 403",
    );
  });

  it("keeps immutable planning separate from explicit consent and recovers existing jobs without starting them", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    let payload: unknown = {
      ...selected,
      status: "consent-required",
      planId: "opaque-plan",
    };
    let status = 200;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      project: selected.project,
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: init?.body
            ? (JSON.parse(String(init.body)) as unknown)
            : undefined,
        });
        return jsonResponse(status, payload);
      },
    });
    const plan = await connection.api.models.planDownload({
      name: selected.name,
      kind: selected.kind,
    });
    expect(plan).toEqual({
      ...selected,
      status: "consent-required",
      planId: "opaque-plan",
    });
    expect(plan).not.toHaveProperty("digest");
    expect(calls).toEqual([
      {
        url: "/engine/api/models/downloads/plan?scope=local",
        method: "POST",
        body: {
          name: selected.name,
          kind: selected.kind,
          project: selected.project,
          scope: "local",
        },
      },
    ]);
    await connection.api.models.planDownload(
      { name: selected.name, kind: selected.kind },
      undefined,
      selected.source,
    );
    expect(calls.at(-1)?.body).toEqual({
      name: selected.name,
      kind: selected.kind,
      project: selected.project,
      scope: "local",
      source: selected.source,
    });
    await connection.api.models.planDownload(
      { name: selected.name, kind: selected.kind },
      undefined,
      selected.source,
      "archive",
    );
    expect(calls.at(-1)?.body).toEqual({
      name: selected.name,
      kind: selected.kind,
      project: selected.project,
      scope: "local",
      source: selected.source,
      location: "archive",
    });
    for (const destinationSpace of [
      { status: "available", filesystem: "shared-volume", freeBytes: 0 },
      { status: "available", filesystem: "shared-volume", freeBytes: 310 },
      { status: "available", filesystem: "other-volume", freeBytes: 1000 },
      { status: "unavailable" },
    ]) {
      payload = {
        ...selected,
        status: "consent-required",
        planId: "opaque-plan",
        destinationSpace,
      };
      expect(await connection.api.models.planDownload(selected)).toEqual(payload);
    }
    for (const destinationSpace of [
      null,
      { status: "unknown" },
      { status: "available", filesystem: "shared-volume", freeBytes: -1 },
      { status: "available", filesystem: "shared-volume", freeBytes: 0.5 },
      { status: "available", freeBytes: 10 },
    ]) {
      payload = {
        ...selected,
        status: "consent-required",
        planId: "opaque-plan",
        destinationSpace,
      };
      await expect(connection.api.models.planDownload(selected)).rejects.toThrow();
    }
    const civitai = {
      ...selected,
      provider: "civitai",
      repo: "19",
      revision: "72",
      source: "https://civitai.com/api/download/models/72?fileId=84",
      status: "consent-required",
      planId: "civitai-plan",
    };
    payload = civitai;
    expect(
      await connection.api.models.planDownload(selected, undefined, civitai.source),
    ).toEqual(civitai);
    expect(calls.at(-1)?.body).toEqual({
      name: selected.name,
      kind: selected.kind,
      project: selected.project,
      scope: "local",
      source: civitai.source,
    });
    payload = active;
    const started = await connection.api.models.startDownload("opaque-plan");
    expect(started).toEqual(active);
    expect(calls.at(-1)?.body).toEqual({
      planId: "opaque-plan",
      consent: true,
    });
    payload = { instance: "server-one", jobs: [active] };
    expect(await connection.api.models.downloads()).toEqual({
      instance: "server-one",
      jobs: [active],
    });
    payload = { ...active, received: 601 };
    expect(await connection.api.models.downloadJob(active.jobId)).toMatchObject({
      received: 601,
      size: 1031,
    });
    expect(calls.at(-1)?.url).toBe(
      "/engine/api/models/downloads/owned%20%2F%20job?scope=local",
    );
    payload = { ...active, status: "cancelling" };
    expect(await connection.api.models.cancelDownload(active.jobId)).toMatchObject({
      status: "cancelling",
    });
    expect(calls.at(-1)?.method).toBe("DELETE");
    status = 404;
    expect(await connection.api.models.downloadJob(active.jobId)).toBeUndefined();
    status = 200;
    payload = { instance: "server-two", jobs: [] };
    expect(await connection.api.models.downloads()).toEqual({
      instance: "server-two",
      jobs: [],
    });
    expect(
      calls.filter((call) => call.url.endsWith("/start?scope=local")),
    ).toHaveLength(1);
  });

  it("retains verified actual paths and reuse independently of collision renaming", async () => {
    const asset = {
      digest: `blake3:${"d".repeat(64)}`,
      name: "existing.safetensors",
      size: selected.size,
      mediaType: "application/octet-stream",
      virtualPath: "model-files/studio-vae/unconventional/existing.safetensors",
    };
    let payload = {
      ...active,
      received: selected.size,
      status: "completed",
      asset,
      path: "/models/unconventional/existing.safetensors",
      reused: true,
      renamed: false,
      indexingPending: true,
    };
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () => jsonResponse(200, payload),
    });
    expect(await connection.api.models.downloadJob("job")).toEqual(payload);
    const exact = { ...payload, digest: asset.digest };
    payload = exact;
    expect(await connection.api.models.downloadJob("job")).toEqual(exact);
    payload = {
      ...exact,
      asset: { ...asset, digest: `blake3:${"e".repeat(64)}` },
    };
    await expect(connection.api.models.downloadJob("job")).rejects.toThrow(
      "Malformed verified model result",
    );
  });

  it.each([
    { status: "local", name: selected.name, kind: selected.kind },
    { status: "duplicate" },
    { status: "destination-required" },
    {
      status: "folder-disabled",
      disabledLocations: ["studio"],
      detail: "Folder not enabled for this project",
    },
    {
      status: "picker-required",
      sources: [
        "https://huggingface.co/first",
        "https://huggingface.co/second",
      ],
    },
  ])("preserves distinct no-download plan states: $status", async (payload) => {
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () => jsonResponse(200, payload),
    });
    expect(await connection.api.models.planDownload(selected)).toEqual(payload);
  });

  it.each([
    { ...active, received: -1 },
    { ...active, received: selected.size + 1 },
    { ...active, size: 1.5 },
    { ...active, status: "invented" },
    { ...active, sha256: "short" },
    { ...active, revision: "main" },
    { ...active, reused: "true" },
    { ...active, status: "completed", path: "/models/partial" },
  ])(
    "rejects malformed progress or unverified completion %#",
    async (payload) => {
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn: async () => jsonResponse(200, payload),
      });
      await expect(connection.api.models.downloadJob("job")).rejects.toThrow();
    },
  );

  it("does not retry failed side-effecting requests and honors aborted metadata reads", async () => {
    let calls = 0;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () => {
        calls++;
        return jsonResponse(409, {});
      },
    });
    await expect(connection.api.models.startDownload("expired")).rejects.toThrow(
      "409",
    );
    expect(calls).toBe(1);
    const abort = new AbortController();
    abort.abort(new Error("closed submission"));
    await expect(connection.api.models.downloads(abort.signal)).rejects.toThrow(
      "closed submission",
    );
    expect(calls).toBe(1);
  });
});

describe("named secrets", () => {
  it("reads fresh account presence and exposes only authorized removal fallback", async () => {
    const absent = {
      name: "service_key",
      set: false,
      source: null,
      fallback: false,
      canManageDeployment: false,
    };
    const own = {
      name: "service_key",
      set: true,
      source: "account",
      fallback: true,
      canManageDeployment: false,
    };
    const deployment = {
      name: "service_key",
      set: true,
      source: "deployment",
      fallback: false,
      canManageDeployment: false,
    };
    let presence = absent as unknown;
    const mutations: { method: string; body: unknown }[] = [];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "secrets",
      token: "account-session",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        if (url === "/engine/api/secrets") {
          expect(init?.cache).toBe("no-store");
          return jsonResponse(200, {
            names: ["service_key", "work-key"],
            canManageDeployment: false,
          });
        }
        expect(url).toBe(
          `/engine/api/secrets/service_key${init?.method === "DELETE" ? "?scope=account" : ""}`,
        );
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer account-session",
        );
        expect(init?.cache).toBe("no-store");
        expect(init?.redirect).toBe("error");
        if (init?.method === "PUT") {
          mutations.push({
            method: "PUT",
            body: JSON.parse(String(init.body)) as unknown,
          });
          presence = own;
        } else if (init?.method === "DELETE") {
          mutations.push({ method: "DELETE", body: init.body });
          presence = deployment;
        }
        return jsonResponse(200, presence);
      },
    });
    expect(await connection.api.identity.secretNames()).toEqual({
      names: ["service_key", "work-key"],
      canManageDeployment: false,
    });
    expect(await connection.api.identity.secret("service_key")).toEqual(absent);
    expect(
      await connection.api.identity.writeSecret(
        "service_key",
        "synthetic credential",
      ),
    ).toEqual(own);
    expect(mutations).toEqual([
      {
        method: "PUT",
        body: { value: "synthetic credential", scope: "account" },
      },
    ]);
    expect(await connection.api.identity.deleteSecret("service_key")).toEqual(
      deployment,
    );
    presence = absent;
    expect(await connection.api.identity.secret("service_key")).toEqual(absent);
    expect(mutations).toHaveLength(2);
    presence = { ...absent, canManageDeployment: true };
    expect(
      (await connection.api.identity.secret("service_key")).canManageDeployment,
    ).toBe(true);
    // A host that has not added the permission field must never expose deployment writes.
    presence = {
      name: "service_key",
      set: true,
      source: "deployment",
      fallback: false,
    };
    expect(
      (await connection.api.identity.secret("service_key")).canManageDeployment,
    ).toBe(false);
    presence = { ...absent, canManageDeployment: "true" };
    await expect(connection.api.identity.secret("service_key")).rejects.toEqual(
      new Error("Cannot access secret. Try again"),
    );
  });

  it("never exports reflected credential values through replies or failures or replays a save", async () => {
    const secret = "synthetic-only-private-value";
    let status = 200;
    let body: unknown = {
      name: "service_key",
      set: true,
      source: "account",
      fallback: false,
      value: secret,
    };
    let networkFailure = false;
    let cancel: AbortController | undefined;
    let writes = 0;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "secrets",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (_url, init) => {
        if (init?.method === "PUT") writes++;
        if (networkFailure) throw new Error(secret);
        cancel?.abort();
        return jsonResponse(status, body);
      },
    });
    await expect(connection.api.identity.secret("service_key")).rejects.toEqual(
      new Error("Cannot access secret. Try again"),
    );
    status = 403;
    body = { error: secret };
    await expect(
      connection.api.identity.writeSecret("service_key", secret),
    ).rejects.toEqual(new Error("Cannot access secret. Try again"));
    expect(writes).toBe(1);
    networkFailure = true;
    await expect(
      connection.api.identity.writeSecret("service_key", secret),
    ).rejects.toEqual(new Error("Cannot access secret. Try again"));
    expect(writes).toBe(2);
    networkFailure = false;
    status = 200;
    body = {
      name: "another_name",
      set: true,
      source: "account",
      fallback: false,
    };
    await expect(connection.api.identity.secret("service_key")).rejects.toEqual(
      new Error("Cannot access secret. Try again"),
    );
    body = {
      name: "service_key",
      set: false,
      source: "deployment",
      fallback: true,
    };
    await expect(connection.api.identity.secret("service_key")).rejects.toEqual(
      new Error("Cannot access secret. Try again"),
    );
    await expect(connection.api.identity.secret("../secrets")).rejects.toThrow(
      "Choose a secret name",
    );
    await expect(
      connection.api.identity.secret("service_key\n"),
    ).rejects.toThrow("Choose a secret name");
    body = {
      name: "service_key",
      set: true,
      source: "account",
      fallback: false,
    };
    cancel = new AbortController();
    await expect(
      connection.api.identity.secret("service_key", cancel.signal),
    ).rejects.toEqual(new Error("Cannot access secret. Try again"));
  });
});

describe("shared model management", () => {
  const folder = {
    id: "studio",
    path: "/models/checkpoints",
    mode: "read" as const,
    visibility: "opt-in" as const,
    kind: "model/checkpoint",
  };
  const state = {
    settings: {
      version: 1 as const,
      locations: [folder],
      downloadLocation: null,
    },
    locations: [
      {
        ...folder,
        mounts: ["studio-checkpoint"],
        enabled: false,
        active: true,
      },
    ],
    revision: "revision-one",
    project: "work / client",
    changesAllowed: true,
    changesNeedRestart: false,
    restartRequired: false,
    pendingRemovals: [],
    hiddenModels: [],
  };

  it("revalidates cached model settings through the declared route", async () => {
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      project: state.project,
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        expect(url).toBe("/engine/api/models/settings?project=work+%2F+client");
        if (new Headers(init?.headers).get("If-None-Match") === '"models-one"')
          return new Response(null, {
            status: 304,
            headers: { etag: '"models-two"' },
          });
        const response = jsonResponse(200, state);
        response.headers.set("etag", '"models-one"');
        return response;
      },
    });
    const cached = await connection.fetchModelSettings();
    expect(connection.modelSettingsEtag).toBe('"models-one"');
    expect(
      await connection.fetchModelSettings({
        ifNoneMatch: connection.modelSettingsEtag,
        cached,
      }),
    ).toBe(cached);
    expect(connection.modelSettingsEtag).toBe('"models-two"');
  });

  it("reports unreadable license requests separately from stale license rules without replay", async () => {
    let status = 400;
    let code = "invalid-request";
    let message = "The license revision must be an integer.";
    const calls: unknown[] = [];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        expect(url).toBe("/engine/api/models/licenses?scope=local");
        expect(init?.method).toBe("PUT");
        calls.push(JSON.parse(String(init?.body)));
        return jsonResponse(status, { error: code, message });
      },
    });
    const settings = {
      revision: 7,
      rules: {
        commercial: "allow",
        "non-commercial": "refuse",
        unknown: "refuse",
      } as const,
      sourceListVersion: "fixture-one",
    };
    await expect(
      connection.api.models.saveLicenses(settings),
    ).rejects.toMatchObject({
      status: 400,
      code,
      serverMessage: message,
    });
    status = 409;
    code = "model-license-rules-refused";
    message = "The license rules changed. Refresh before saving.";
    await expect(
      connection.api.models.saveLicenses(settings),
    ).rejects.toMatchObject({
      status: 409,
      code,
      serverMessage: message,
    });
    const body = { revision: 7, rules: settings.rules };
    expect(calls).toEqual([body, body]);
  });

  it("keeps discovery incomplete and unavailable facts distinct and rejects mismatched or malformed observations", async () => {
    const fixtures = JSON.parse(
      readFileSync(
        new URL("./fixtures/model-location-children.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, unknown>;
    let payload: unknown = fixtures["available"];
    let status = 200;
    let requested: { url: string; init: RequestInit | undefined } | undefined;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      project: state.project,
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        requested = { url, init };
        return jsonResponse(status, payload);
      },
    });
    const read = () =>
      connection.api.models.locationChildren("studio / models", "shared:7");
    const available = await read();
    expect(requested?.url).toBe(
      "/engine/api/models/locations/studio%20%2F%20models/children?project=work+%2F+client&revision=shared%3A7",
    );
    expect(requested?.init?.cache).toBe("no-store");
    expect(available.children.status).toBe("available");
    if (available.children.status === "unavailable")
      throw new Error("Expected discovered entries");
    expect(
      available.children.entries.find((row) => row.name === "upscale_models")
        ?.kinds,
    ).toEqual(["model/upscale", "model/upscaler"]);
    expect(
      available.children.entries.find((row) => row.name === "not_a_known_kind"),
    ).toEqual({ name: "not_a_known_kind", kinds: [], state: "available" });
    expect(
      available.children.entries.find((row) => row.name === "linked")?.state,
    ).toBe("symlink");
    for (const key of ["truncated", "unavailable"]) {
      payload = fixtures[key];
      expect((await read()).children.status).toBe(key);
    }
    payload = {
      ...available,
      children: { status: "unavailable", reason: "unsupported" },
    };
    expect((await read()).children).toEqual({
      status: "unavailable",
      reason: "unsupported",
    });
    for (const invalid of [
      { ...available, location: "another-root" },
      { ...available, revision: "shared:6" },
      { ...available, children: { status: "available" } },
      {
        ...available,
        children: {
          status: "available",
          entries: [
            ...available.children.entries,
            available.children.entries[0],
          ],
        },
      },
      { ...available, children: { status: "unavailable", reason: "unknown" } },
      {
        ...available,
        children: {
          status: "available",
          entries: [{ name: "linked", kinds: [], state: "available-ish" }],
        },
      },
      {
        ...available,
        children: {
          status: "available",
          entries: [
            { name: "models", kinds: ["media/image"], state: "available" },
          ],
        },
      },
    ]) {
      payload = invalid;
      await expect(read()).rejects.toThrow("Malformed model folder children");
    }
    status = 409;
    payload = { error: "model settings changed; refresh" };
    await expect(read()).rejects.toMatchObject({ status: 409 });
    const cancel = new AbortController();
    cancel.abort(new Error("Panel closed"));
    await expect(
      connection.api.models.locationChildren(
        "studio / models",
        "shared:7",
        cancel.signal,
      ),
    ).rejects.toThrow("Panel closed");
    let transportSignal: AbortSignal | undefined;
    const waiting = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (_, init) => {
        transportSignal = init?.signal ?? undefined;
        return new Promise((_, reject) =>
          transportSignal?.addEventListener(
            "abort",
            () => reject(transportSignal?.reason),
            { once: true },
          ),
        );
      },
    });
    const closing = new AbortController();
    const pending = waiting.api.models.locationChildren(
      "studio / models",
      "shared:7",
      closing.signal,
    );
    const canceled = expect(pending).rejects.toThrow("Panel closed");
    closing.abort(new Error("Panel closed"));
    await canceled;
    expect(transportSignal?.aborted).toBe(true);
  });

  it("inspects a folder that is not added yet and reads whether folder changes wait for a restart", async () => {
    const fixtures = JSON.parse(
      readFileSync(
        new URL("./fixtures/model-location-children.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, Record<string, unknown>>;
    const {
      location: _location,
      revision: _revision,
      ...listing
    } = fixtures["available"]!;
    let payload: unknown = { ...listing, path: "/new models" };
    let requested: { url: string; init: RequestInit | undefined } | undefined;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        requested = { url, init };
        return jsonResponse(200, payload);
      },
    });
    const inspected = await connection.api.models.inspectLocation("/new models");
    expect(requested?.url).toBe("/engine/api/models/inspect");
    expect(requested?.init?.method).toBe("POST");
    expect(JSON.parse(String(requested?.init?.body))).toEqual({
      path: "/new models",
    });
    expect(inspected.path).toBe("/new models");
    expect(inspected.children.status).toBe("available");
    payload = { ...listing };
    await expect(connection.api.models.inspectLocation("/new models")).rejects.toThrow(
      "Malformed model folder children",
    );

    const { changesNeedRestart: _changesNeedRestart, ...olderEngine } = state;
    payload = olderEngine;
    expect((await connection.fetchModelSettings()).changesNeedRestart).toBe(
      false,
    );
    payload = { ...state, changesNeedRestart: true };
    expect((await connection.fetchModelSettings()).changesNeedRestart).toBe(
      true,
    );
    payload = { ...state, changesNeedRestart: "yes" };
    await expect(connection.fetchModelSettings()).rejects.toThrow(
      "Malformed model settings",
    );
  });

  it("preserves shared configuration separately from project state and sends revision-checked edits", async () => {
    const calls: { url: string; body: unknown }[] = [];
    let status = 200;
    let payload: unknown = state;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      project: state.project,
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        calls.push({
          url,
          body: init?.body
            ? (JSON.parse(String(init.body)) as unknown)
            : undefined,
        });
        return jsonResponse(status, payload);
      },
    });
    await expect(connection.fetchModelSettings()).resolves.toEqual(state);
    expect(calls.at(-1)?.url).toBe(
      "/engine/api/models/settings?project=work+%2F+client",
    );
    await expect(
      connection.api.models.saveSettings(state.settings, state.revision),
    ).resolves.toEqual(state);
    expect(calls.at(-1)?.body).toEqual({
      settings: state.settings,
      revision: "revision-one",
    });
    payload = {
      ...state,
      settings: { ...state.settings, readFoldersWhileRunning: true },
    };
    const loaded = await connection.fetchModelSettings();
    expect(loaded.settings.readFoldersWhileRunning).toBe(true);
    payload = {
      ...state,
      locations: [
        {
          ...state.locations[0],
          readError: "Permission denied: /models/checkpoints",
        },
      ],
    };
    const unreadable = await connection.fetchModelSettings();
    expect(unreadable.locations[0]?.readError).toBe(
      "Permission denied: /models/checkpoints",
    );
    expect(unreadable.settings).toEqual(state.settings);
    await connection.api.models.saveSettings(
      { ...loaded.settings, locations: [] },
      loaded.revision,
    );
    expect(calls.at(-1)?.body).toEqual({
      settings: {
        ...state.settings,
        locations: [],
        readFoldersWhileRunning: true,
      },
      revision: state.revision,
    });
    payload = {
      ...state,
      locations: [{ ...state.locations[0], enabled: true }],
      restartRequired: true,
    };
    await expect(
      connection.api.models.projectLocation("studio / second", true),
    ).resolves.toMatchObject({
      restartRequired: true,
      locations: [{ enabled: true }],
    });
    expect(calls.at(-1)).toEqual({
      url: "/engine/api/models/locations/studio%20%2F%20second/projects/work%20%2F%20client",
      body: { enabled: true },
    });
    status = 409;
    await expect(
      connection.api.models.saveSettings(state.settings, state.revision),
    ).rejects.toMatchObject({ status: 409 });
    status = 400;
    payload = {
      error: "invalid-request",
      message: "not a directory: /archive/models",
    };
    await expect(
      connection.api.models.saveSettings(state.settings, state.revision),
    ).rejects.toMatchObject({
      status: 400,
      serverMessage: "not a directory: /archive/models",
    });
    status = 403;
    await expect(connection.fetchModelSettings()).rejects.toThrow("403");
  });

  it.each([
    { ...state, changesAllowed: "true" },
    {
      ...state,
      settings: { ...state.settings, readFoldersWhileRunning: "true" },
    },
    { ...state, locations: [{ ...state.locations[0], enabled: "false" }] },
    { ...state, locations: [{ ...state.locations[0], readError: true }] },
    {
      ...state,
      locations: [{ ...state.locations[0], path: "/another/folder" }],
    },
    { ...state, locations: [] },
    { ...state, settings: { ...state.settings, downloadLocation: "studio" } },
    {
      ...state,
      settings: {
        ...state.settings,
        locations: [{ ...folder, visibility: "hidden" }],
      },
    },
  ])(
    "rejects malformed or contradictory management state %#",
    async (payload) => {
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn: async () => jsonResponse(200, payload),
      });
      await expect(connection.fetchModelSettings()).rejects.toThrow(
        "Malformed model settings",
      );
    },
  );

  it("keeps model visibility and name guesses in the connection project without replaying failed mutations", async () => {
    const asset = {
      digest: `blake3:${"a".repeat(64)}`,
      virtualPath: "mounts/studio-checkpoint/a.safetensors",
    };
    const hidden = {
      name: "a.safetensors",
      kind: "model/checkpoint",
      identities: [asset.digest],
    };
    const calls: { url: string; method: string | undefined; body: unknown }[] =
      [];
    let status = 200;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/engine",
      clientId: "test",
      project: "isolated",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        const body =
          init?.body === undefined
            ? undefined
            : (JSON.parse(String(init.body)) as unknown);
        calls.push({ url, method: init?.method, body });
        return jsonResponse(
          status,
          url.endsWith("/guess")
            ? { matches: [] }
            : {
                ...state,
                project: "isolated",
                hiddenModels: init?.method === "PUT" ? [hidden] : [],
              },
        );
      },
    });
    await expect(
      connection.api.models.hideModel(asset, hidden.kind),
    ).resolves.toMatchObject({ project: "isolated", hiddenModels: [hidden] });
    await expect(connection.api.models.unhideModel(asset.digest)).resolves.toMatchObject({
      hiddenModels: [],
    });
    expect(calls.slice(0, 2)).toEqual([
      {
        url: "/engine/api/models/hidden/isolated",
        method: "PUT",
        body: { asset, kind: hidden.kind },
      },
      {
        url: `/engine/api/models/hidden/isolated?identity=${encodeURIComponent(asset.digest)}`,
        method: "DELETE",
        body: undefined,
      },
    ]);
    await connection.guessAssets(["a.safetensors"]);
    expect(calls.at(-1)?.body).toEqual({
      names: ["a.safetensors"],
      project: "isolated",
    });
    status = 409;
    await expect(connection.api.models.hideModel(asset, hidden.kind)).rejects.toThrow(
      "409",
    );
    expect(calls).toHaveLength(4);
  });

  it("scopes both mount browser routes and search to the selected project", async () => {
    const urls: URL[] = [];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "https://engine.example",
      clientId: "test",
      project: "isolated",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url) => {
        urls.push(new URL(url));
        return jsonResponse(200, { entries: [] });
      },
    });
    await connection.listMountEntries("studio-checkpoint", {
      q: "asymmetric",
      recursive: false,
      path: "nested",
    });
    await connection.listMountFolder("studio-checkpoint", "nested");
    expect(urls.map((url) => url.searchParams.get("project"))).toEqual([
      "isolated",
      "isolated",
    ]);
    expect(urls[0]?.searchParams.get("q")).toBe("asymmetric");
    expect(urls[0]?.searchParams.get("recursive")).toBe("false");
    expect(urls[1]?.searchParams.get("path")).toBe("nested");
  });

  it("pages the requested mount scope in server order with modification times", async () => {
    const calls: { url: URL; signal: AbortSignal | null | undefined }[] = [];
    const entry = {
      virtualPath: "mounts/output/nested/a.png",
      name: "a.png",
      digest: "blake3:a",
      size: 7,
      mediaType: "image/png",
      modifiedAt: 1700000123.75,
    };
    let status = 200;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "https://engine.example",
      clientId: "test",
      project: "work / client",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        calls.push({ url: new URL(url), signal: init?.signal });
        return jsonResponse(status, {
          entries: [entry, { ...entry, modifiedAt: "yesterday" }],
          cursor: "next",
          total: 63,
        });
      },
    });
    const signal = new AbortController().signal;
    const page = await connection.listMountEntries(undefined, {
      q: "a",
      recursive: true,
      sort: "newest",
      limit: 60,
      signal,
    });
    expect(page).toEqual({ entries: [entry], cursor: "next", total: 63 });
    expect(calls[0]?.url.pathname).toBe("/api/mounts/entries");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      project: "work / client",
      q: "a",
      recursive: "true",
      sort: "newest",
      limit: "60",
    });
    expect(calls[0]?.signal).toBe(signal);
    await connection.listMountEntries("output / extra", {
      path: "nested",
      recursive: false,
      sort: "name",
      cursor: page.cursor!,
    });
    expect(calls[1]?.url.pathname).toBe(
      "/api/mounts/output%20%2F%20extra/entries",
    );
    expect(Object.fromEntries(calls[1]!.url.searchParams)).toEqual({
      project: "work / client",
      path: "nested",
      recursive: "false",
      sort: "name",
      cursor: "next",
    });
    await connection.listMountEntries(undefined, {
      mountIds: ["input / local", "output"],
      sort: "newest",
    });
    expect(calls[2]?.url.searchParams.getAll("mount")).toEqual([
      "input / local",
      "output",
    ]);
    expect(
      await connection.listMountEntries(undefined, { mountIds: [] }),
    ).toEqual({ entries: [], total: 0 });
    expect(calls).toHaveLength(3);
    status = 400;
    await expect(
      connection.listMountEntries(undefined, { cursor: page.cursor! }),
    ).rejects.toMatchObject({
      method: "GET",
      path: "/api/mounts/entries",
      status: 400,
    });
  });
});

describe("mount listing decode", () => {
  it("deletes a folder with revision and confirmation in the query and no body", async () => {
    const requests: { url: URL; body: BodyInit | null | undefined; method: string | undefined }[] = [];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "https://engine.example/native",
      clientId: "test",
      fetchFn: async (url, init) => {
        requests.push({ url: new URL(url), body: init?.body, method: init?.method });
        return jsonResponse(200, { removed: true, remainingFiles: 0 });
      },
    });
    expect(await connection.api.mounts.deleteFolder("output / extra", 0, "remove + files")).toEqual({ removed: true, remainingFiles: 0 });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("DELETE");
    expect(requests[0]?.url.pathname).toBe("/native/api/mounts/output%20%2F%20extra/removal");
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ revision: "0", confirmation: "remove + files" });
    expect(requests[0]?.body).toBeUndefined();
  });

  it.each([
    [
      { error: "mount-directory-missing", message: "Not a directory: /archive/plates." },
      "Not a directory: /archive/plates.",
    ],
    [{ error: { message: "not a supported refusal" } }, undefined],
  ])(
    "retains a mount grant refusal with a status fallback",
    async (body, expected) => {
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "",
        clientId: "test",
        fetchFn: async () => jsonResponse(400, body),
      });
      await expect(
        connection.api.mounts.add("plates", "/archive/plates", "readwrite"),
      ).rejects.toMatchObject({ status: 400, serverMessage: expected });
    },
  );

  const connectionWith = (
    mounts: unknown,
    outputMount?: unknown,
    mountChangesAllowed: unknown = true,
  ): DinksterConnection =>
    new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () =>
        jsonResponse(200, {
          mounts,
          mountChangesAllowed,
          ...(outputMount === undefined ? {} : { outputMount }),
        }),
    });

  it("changes save access with the displayed revision and project, retaining a stale refusal", async () => {
    const requests: { url: string; body: unknown }[] = [];
    const mount = {
      id: "plates",
      path: "/plates",
      mode: "readwrite",
      state: "ready",
      saveError: "Cannot save here: Permission denied",
    };
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/native",
      clientId: "test",
      project: "my project",
      fetchFn: async (url, init) => {
        if (init?.method === "PUT") {
          requests.push({
            url: String(url),
            body: JSON.parse(String(init.body)),
          });
          return jsonResponse(409, {
            error: "stale-mount-revision",
            message: "Mount settings changed; refresh before saving.",
          });
        }
        return String(url).includes("/locations")
          ? jsonResponse(200, { mounts: [mount], activeMounts: [mount] })
          : jsonResponse(200, {
              mounts: [mount],
              revision: "displayed-revision",
              mountChangesAllowed: true,
            });
      },
    });
    const settings = await connection.fetchMountSettings();
    expect(settings.mounts[0]?.saveError).toBe(
      "Cannot save here: Permission denied",
    );
    expect(
      (await connection.fetchMountLocations()).activeMounts?.[0]?.saveError,
    ).toBe(mount.saveError);
    await expect(
      connection.api.mounts.access("plates", "read", settings.revision!),
    ).rejects.toMatchObject({
      status: 409,
      serverMessage: "Mount settings changed; refresh before saving.",
    });
    expect(requests).toEqual([
      {
        url: "/native/api/mounts/plates/access?project=my+project",
        body: { mode: "read", revision: "displayed-revision" },
      },
    ]);
  });

  it.each([200, 503])(
    "answers an older mount read with the newer snapshot after a late HTTP %s response",
    async (status) => {
      let finish!: (response: Response) => void;
      let obsoleteSignal: AbortSignal | null | undefined;
      const current = {
        mounts: [{ id: "current", mode: "readwrite", state: "ready" }],
        mountChangesAllowed: true,
        outputMount: "current",
        importMount: "incoming",
      };
      const fetchFn = vi
        .fn<FetchLike>()
        .mockImplementationOnce(
          (_url, init) =>
            new Promise((resolve) => {
              finish = resolve;
              obsoleteSignal = init?.signal;
            }),
        )
        .mockResolvedValue(jsonResponse(200, current));
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn,
      });
      const older = connection.fetchMountSettings();
      await expect(
        connection.fetchMountSettings({ fresh: true }),
      ).resolves.toEqual(current);
      expect(obsoleteSignal?.aborted).toBe(true);
      await expect(older).resolves.toEqual(current);
      finish(
        jsonResponse(status, {
          mounts: [{ id: "removed", mode: "read", state: "ready" }],
          outputMount: "removed",
        }),
      );
      await expect(older).resolves.toEqual(current);
      expect(connection.mountError.get()).toBeUndefined();
    },
  );

  it("shares a current mount snapshot after full event bursts overtake reconnect reads", async () => {
    let finish!: (response: Response) => void;
    let finishRefresh!: (response: Response) => void;
    let refreshStarted!: () => void;
    const refreshing = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    const signals: (AbortSignal | null | undefined)[] = [];
    const snapshot = (id: string) =>
      jsonResponse(200, {
        mounts: [{ id, mode: "readwrite", state: "ready" }],
        outputMount: id,
        mountChangesAllowed: true,
      });
    const fetchFn = vi
      .fn<FetchLike>()
      .mockImplementationOnce((_url, init) => {
        signals.push(init?.signal);
        return new Promise((resolve) => {
          finish = resolve;
        });
      })
      .mockImplementationOnce((_url, init) => {
        signals.push(init?.signal);
        refreshStarted();
        return new Promise((resolve) => {
          finishRefresh = resolve;
        });
      })
      .mockImplementation(async () => snapshot("current"));
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn,
    });
    const reads = [connection.fetchMountSettings()];
    connection.onMountsChanged(() => {
      reads.push(connection.fetchMountSettings());
    });
    connection.ingest({ type: "mounts_changed", progressOnly: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) connection.ingest({ type: "mounts_changed" });
    const firstBurstReads = fetchFn.mock.calls.length;
    finish(snapshot("obsolete"));
    await refreshing;
    for (let i = 0; i < 20; i++) connection.ingest({ type: "mounts_changed" });
    const secondBurstReads = fetchFn.mock.calls.length;
    finishRefresh(snapshot("also-obsolete"));
    expect((await Promise.all(reads)).map((read) => read.outputMount)).toEqual(
      Array.from({ length: 42 }, () => "current"),
    );
    expect(firstBurstReads).toBe(1);
    expect(secondBurstReads).toBe(2);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(signals.every((signal) => signal?.aborted === false)).toBe(true);
  });

  it("does not clear a newer mount failure when an older snapshot arrives", async () => {
    let finish!: (response: Response) => void;
    const fetchFn = vi
      .fn<FetchLike>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(jsonResponse(503, {}));
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn,
    });
    const older = connection.fetchMountSettings();
    await expect(
      connection.fetchMountSettings({ fresh: true }),
    ).rejects.toThrow("GET /api/mounts failed: 503");
    finish(jsonResponse(200, { mounts: [], outputMount: "removed" }));
    await expect(older).rejects.toThrow("GET /api/mounts failed: 503");
    expect(connection.mountError.get()).toBe("The engine reported an error.");
  });

  it("batches asset location lookups via POST /api/mounts/locations and routes model_downloads_changed", async () => {
    const digestA = `blake3:${"a".repeat(64)}`;
    const digestB = `blake3:${"b".repeat(64)}`;
    let socket!: WebSocketLike;
    const calls: { method: string; url: string; body?: string }[] = [];
    const fetchFn = vi.fn<FetchLike>(async (input, init) => {
      calls.push({
        method: init?.method ?? "GET",
        url: String(input),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return jsonResponse(200, {
        locationsByDigest: {
          [digestA]: [{ storage: "vault", path: "/vault/a" }],
          [digestB]: [
            {
              storage: "mount",
              mount: "imports",
              virtualPath: "mounts/imports/b.png",
              path: "/imports/b.png",
            },
          ],
        },
      });
    });
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "/native",
      clientId: "test",
      project: "film",
      webSocketFactory: () => {
        socket = {
          binaryType: "",
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send() {},
          close() {},
        };
        return socket;
      },
      fetchFn,
    });
    connection.connect();
    socket.onopen?.({});
    const downloadPing = vi.fn();
    connection.onModelDownloadsChanged(downloadPing);
    socket.onmessage?.({
      data: JSON.stringify({ type: "model_downloads_changed" }),
    });
    expect(downloadPing).toHaveBeenCalledTimes(1);
    const batch = await connection.fetchAssetLocationsBatch([
      digestA,
      digestB,
      digestA,
    ]);
    expect(calls).toEqual([
      {
        method: "POST",
        url: "/native/api/mounts/locations",
        body: JSON.stringify({
          digests: [digestA, digestB],
          scope: "local",
          project: "film",
        }),
      },
    ]);
    expect(batch.get(digestA)).toEqual([
      { storage: "vault", path: "/vault/a" },
    ]);
    expect(batch.get(digestB)).toEqual([
      {
        storage: "mount",
        mount: "imports",
        virtualPath: "mounts/imports/b.png",
        path: "/imports/b.png",
      },
    ]);
    connection.disconnect();
  });

  it("times out a stalled mount read, ignores its late completion, and clears health on retry", async () => {
    vi.useFakeTimers();
    const details: string[] = [];
    const unsubscribe = subscribeRequestFailures((failure) =>
      details.push(failure.message),
    );
    try {
      let finish!: (response: Response) => void;
      const fetchFn = vi
        .fn<FetchLike>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        )
        .mockResolvedValue(
          jsonResponse(200, { mounts: [], outputMount: "renders", mountChangesAllowed: true }),
        );
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn,
      });
      const first = connection
        .fetchMountSettings()
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(requestFailureReason(await first)).toBe(
        "The engine did not answer.",
      );
      expect(details).toEqual(["GET /api/mounts failed: no answer"]);
      expect(connection.mountError.get()).toBe("The engine did not answer.");
      finish(jsonResponse(200, { mounts: [], outputMount: "stale" }));
      await Promise.resolve();
      expect(connection.mountError.get()).toBe("The engine did not answer.");
      await expect(connection.fetchMountSettings()).resolves.toMatchObject({
        outputMount: "renders",
      });
      expect(connection.mountError.get()).toBeUndefined();
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  it("does not commit a schema catalog that arrives after its deadline", async () => {
    vi.useFakeTimers();
    try {
      let finish!: (response: Response) => void;
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      });
      const first = expect(connection.fetchSchemas()).rejects.toThrow(
        "timed out after 30 seconds",
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await first;
      finish(jsonResponse(200, nodesPayload));
      await vi.advanceTimersByTimeAsync(0);
      expect(connection.currentRegistry).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("decodes mountChangesAllowed as an exact boolean", async () => {
    await expect(
      connectionWith([], undefined, true).fetchMountSettings(),
    ).resolves.toMatchObject({ mountChangesAllowed: true });
    await expect(
      connectionWith([], undefined, false).fetchMountSettings(),
    ).resolves.toMatchObject({ mountChangesAllowed: false });
  });

  it("decodes the selected output mount and host path", async () => {
    const settings = await connectionWith(
      [
        {
          id: "output",
          mode: "readwrite",
          state: "ready",
          path: "/library/output",
        },
      ],
      "output",
    ).fetchMountSettings();
    expect(settings).toEqual({
      outputMount: "output",
      mountChangesAllowed: true,
      mounts: [
        {
          id: "output",
          mode: "readwrite",
          state: "ready",
          path: "/library/output",
        },
      ],
    });
    for (const unset of [undefined, null]) {
      await expect(
        connectionWith(
          [{ id: "output", mode: "readwrite", state: "ready" }],
          unset,
        ).fetchMountSettings(),
      ).resolves.toEqual({
        mounts: [{ id: "output", mode: "readwrite", state: "ready" }],
        mountChangesAllowed: true,
      });
    }
    await expect(connectionWith([], 42).fetchMountSettings()).rejects.toThrow(
      "malformed output mount",
    );
  });

  it("decodes the server vocabulary: 'read' and 'readwrite'", async () => {
    // The real server (dinkster_assets MOUNT_MODES) says 'read', never
    // 'readonly'. A decoder that guessed 'readonly' silently hid every
    // read mount (comfy-input, comfy-models) - this pins the actual words.
    const mounts = await connectionWith([
      {
        id: "comfy-input",
        mode: "read",
        state: "ready",
        kind: "media/image",
        entryCount: 3,
      },
      { id: "comfy-output", mode: "readwrite", state: "ready" },
    ]).listMounts();
    expect(mounts.map((m) => m.id)).toEqual(["comfy-input", "comfy-output"]);
    expect(mounts.map((m) => m.mode)).toEqual(["read", "readwrite"]);
    expect(mounts.map((m) => m.kind)).toEqual(["media/image", undefined]);
    expect(mounts.map((m) => m.entryCount)).toEqual([3, undefined]);
  });

  it("accepts an unconfigured output without losing configured sources", async () => {
    const mounts = [{ id: "inputs", mode: "read", state: "ready" }];
    const { conn } = submitHarness(() =>
      jsonResponse(200, {
        mounts,
        outputMount: null,
        activeOutputMount: null,
        mountChangesAllowed: true,
      }),
    );
    await expect(conn.fetchMountSettings()).resolves.toEqual({
      mounts,
      mountChangesAllowed: true,
    });
    await expect(conn.listMounts()).resolves.toEqual(mounts);
  });

  it("decodes bounded mount scan progress and rejects malformed counters", async () => {
    const progress = {
      filesDone: 4,
      filesTotal: 10,
      bytesDone: 1024,
      bytesTotal: 4096,
      elapsedSeconds: 2.5,
    };
    const mounts = await connectionWith([
      {
        id: "scanning",
        mode: "read",
        state: "scanning",
        scanProgress: progress,
      },
      {
        id: "waiting",
        mode: "read",
        state: "scanning",
        scanProgress: { ...progress, waitingForRun: true },
      },
      {
        id: "invalid-wait",
        mode: "read",
        state: "scanning",
        scanProgress: { ...progress, waitingForRun: "true" },
      },
      {
        id: "impossible-files",
        mode: "read",
        state: "scanning",
        scanProgress: { ...progress, filesDone: 11 },
      },
      {
        id: "impossible-bytes",
        mode: "read",
        state: "scanning",
        scanProgress: { ...progress, bytesDone: 4097 },
      },
      {
        id: "fractional-files",
        mode: "read",
        state: "scanning",
        scanProgress: { ...progress, filesDone: 1.5 },
      },
    ]).listMounts();
    expect(mounts).toEqual([
      {
        id: "scanning",
        mode: "read",
        state: "scanning",
        scanProgress: progress,
      },
      {
        id: "waiting",
        mode: "read",
        state: "scanning",
        scanProgress: { ...progress, waitingForRun: true },
      },
    ]);
  });

  it.each([undefined, "default", "film"])(
    "persists the output for project %s without changing another project",
    async (project) => {
      const requests: { url: string; init?: RequestInit }[] = [];
      let refused = false;
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "http://native",
        clientId: "test",
        ...(project === undefined ? {} : { project }),
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn: async (url, init) => {
          requests.push({ url: String(url), ...(init ? { init } : {}) });
          if (refused && init?.method === "PUT")
            return jsonResponse(409, {
              error: "mount-not-writable",
              message: "Cannot save here: Permission denied",
            });
          return jsonResponse(200, {
            mounts: [{ id: "renders", mode: "readwrite", state: "ready" }],
            mountChangesAllowed: true,
            outputMount: null,
            activeOutputMount: null,
            restartRequired: true,
            pendingRemovals: ["old"],
          });
        },
      });
      await connection.selectOutputMount("renders");
      expect(requests).toEqual([
        {
          url: `http://native/api/mounts${project === "film" ? "?project=film" : ""}`,
          init: { method: "GET", signal: expect.any(AbortSignal) },
        },
        ...(project === "film"
          ? []
          : [
              {
                url: "http://native/api/mounts/output",
                init: {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ id: "renders" }),
                },
              },
            ]),
        {
          url: `http://native/api/mounts/projects/${project ?? "default"}`,
          init: {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mounts: ["renders"],
              outputMount: "renders",
            }),
          },
        },
      ]);
      refused = true;
      await expect(
        connection.selectOutputMount("renders"),
      ).rejects.toMatchObject({
        status: 409,
        serverMessage: "Cannot save here: Permission denied",
      });
    },
  );

  it("keeps operator configured and active locations distinct across pending changes", async () => {
    const active = {
      id: "plates",
      path: "/live/plates",
      mode: "readwrite",
      state: "failed",
      error: "Permission denied: /live/plates",
    };
    const payload = {
      mounts: [
        {
          id: "plates",
          path: "/configured/new-plates",
          mode: "read",
          state: "restart-required",
          source: "config",
          kind: "image",
          entryCount: 17,
        },
      ],
      activeMounts: [active],
      importMount: "plates",
    };
    const { conn } = submitHarness(() => jsonResponse(200, payload));
    expect(await conn.fetchMountLocations()).toEqual(payload);
    const unconfigured = submitHarness(() =>
      jsonResponse(200, { ...payload, importMount: null }),
    ).conn;
    expect(await unconfigured.fetchMountLocations()).toEqual({
      ...payload,
      importMount: null,
    });
    for (const importMount of ["", false, 12, {}]) {
      const invalid = submitHarness(() =>
        jsonResponse(200, { ...payload, importMount }),
      ).conn;
      await expect(invalid.fetchMountLocations()).rejects.toThrow(
        "malformed import mount",
      );
    }
    const missingActive = submitHarness(() =>
      jsonResponse(200, { mounts: payload.mounts }),
    ).conn;
    expect(await missingActive.fetchMountLocations()).toEqual({
      mounts: payload.mounts,
    });
    const malformed = submitHarness(() =>
      jsonResponse(200, {
        ...payload,
        activeMounts: [{ ...active, mode: "readonly" }],
      }),
    ).conn;
    await expect(malformed.fetchMountLocations()).rejects.toThrow(
      "malformed active mount",
    );
    const forbidden = submitHarness(() => jsonResponse(403, {})).conn;
    await expect(forbidden.fetchMountLocations()).rejects.toThrow("403");
  });

  it("queries exact asset locations with local scope and the connection project, rejecting failed or malformed responses", async () => {
    const digest = `blake3:${"a".repeat(64)}`;
    const urls: string[] = [];
    const locations = [
      {
        storage: "mount",
        mount: "imports",
        virtualPath: "mounts/imports/final-2.png",
        path: "/imports/final-2.png",
      },
      { storage: "vault", path: "/vault/aa/file" },
    ];
    let response = jsonResponse(200, { locations });
    const conn = new DinksterConnection({
      id: C0,
      project: "p-film",
      baseUrl: "http://native",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url) => {
        urls.push(String(url));
        return response.clone();
      },
    });
    expect(await conn.fetchAssetLocations(digest)).toEqual([
      "/imports/final-2.png",
      "/vault/aa/file",
    ]);
    expect(await conn.fetchAssetLocationDetails(digest)).toEqual(locations);
    const query = new URL(urls[0]!).searchParams;
    expect(Object.fromEntries(query)).toEqual({
      digest,
      scope: "local",
      project: "p-film",
    });
    response = jsonResponse(403, {});
    await expect(conn.fetchAssetLocations(digest)).rejects.toThrow("403");
    response = jsonResponse(200, { mounts: [] });
    await expect(conn.fetchAssetLocations(digest)).rejects.toThrow(
      "malformed response",
    );
  });
});

describe("runtime settings transport", () => {
  it("reads, updates scalars and clears an encoded field through the declared area", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const section = { value: 17, writable: true };
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "http://engine.test",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        requests.push({
          url: String(url),
          ...(init === undefined ? {} : { init }),
        });
        return requests.length === 4
          ? jsonResponse(409, {
              error: "settings-stale",
              message: "Refresh before saving.",
            })
          : jsonResponse(
              200,
              requests.length === 1 ? { settings: { jobs: section } } : section,
            );
      },
    });
    expect(await connection.api.runtimeSettings.settings()).toEqual({
      settings: { jobs: section },
    });
    expect(
      await connection.api.runtimeSettings.update("memory headroom", 17),
    ).toEqual(section);
    expect(
      await connection.api.runtimeSettings.clear("logging", "pack/a+b"),
    ).toEqual(section);
    expect(
      requests.map(({ url, init }) => [url, init?.method, init?.body]),
    ).toEqual([
      ["http://engine.test/api/settings", "GET", undefined],
      ["http://engine.test/api/settings/memory%20headroom", "PUT", "17"],
      [
        "http://engine.test/api/settings/logging?field=pack%2Fa%2Bb",
        "DELETE",
        undefined,
      ],
    ]);
    await expect(
      connection.api.runtimeSettings.update("jobs", {}),
    ).rejects.toMatchObject({
      status: 409,
      code: "settings-stale",
      serverMessage: "Refresh before saving.",
    });
  });

  it("preserves structured 400 fields and 403 mutation errors", async () => {
    const replies = [
      jsonResponse(400, {
        error: "invalid-settings",
        category: "worker-comfy-args",
        message: "Dinkster owns --port",
        offendingFlag: "--port",
        owner: "Dinkster server",
      }),
      jsonResponse(400, {
        error: "invalid-settings",
        category: "jobs",
        message: "jobs.maxRunningJobs must be an integer >= 1",
      }),
      jsonResponse(400, {
        error: "invalid-settings",
        category: "worker-comfy-args",
        message: "bad flag type",
        offendingFlag: 42,
        owner: "Dinkster server",
      }),
      jsonResponse(400, {
        error: "invalid-settings",
        category: "worker-comfy-args",
        message: "bad owner type",
        offendingFlag: "--port",
        owner: { name: "Dinkster server" },
      }),
      jsonResponse(403, {
        error: "settings-changes-disabled",
        category: "logging",
        granted: ["jobs"],
      }),
    ];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () => replies.shift()!,
    });
    await expect(
      connection.api.runtimeSettings.update("worker-comfy-args", [
        "--port",
        "8188",
      ]),
    ).rejects.toMatchObject({
      status: 400,
      body: expect.objectContaining({
        error: "invalid-settings",
        offendingFlag: "--port",
        owner: "Dinkster server",
      }),
      message: "Dinkster owns --port",
      offendingFlag: "--port",
      owner: "Dinkster server",
    });
    const withoutExtendedFields = connection.api.runtimeSettings.update(
      "jobs",
      {
        maxRunningJobs: 0,
      },
    );
    await expect(withoutExtendedFields).rejects.toMatchObject({
      status: 400,
      body: expect.objectContaining({ error: "invalid-settings" }),
      message: "jobs.maxRunningJobs must be an integer >= 1",
      offendingFlag: undefined,
      owner: undefined,
    });
    await expect(
      connection.api.runtimeSettings.update("worker-comfy-args", ["--port"]),
    ).rejects.toMatchObject({
      status: 400,
      body: expect.objectContaining({
        error: "invalid-settings",
        owner: "Dinkster server",
      }),
      offendingFlag: undefined,
      owner: "Dinkster server",
    });
    await expect(
      connection.api.runtimeSettings.update("worker-comfy-args", ["--port"]),
    ).rejects.toMatchObject({
      status: 400,
      body: expect.objectContaining({
        error: "invalid-settings",
        offendingFlag: "--port",
      }),
      offendingFlag: "--port",
      owner: undefined,
    });
    await expect(
      connection.api.runtimeSettings.update("logging", {
        level: "info",
        overrides: {},
      }),
    ).rejects.toMatchObject({
      status: 403,
      body: expect.objectContaining({ error: "settings-changes-disabled" }),
      message: "Changes to logging are not granted (granted: jobs)",
    });
  });
});

describe("pack settings transport", () => {
  const response = {
    packId: "pack/one",
    displayName: "Pack One",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean", title: "Enabled", default: true },
        quality: {
          type: "integer",
          title: "Quality",
          default: 2,
          minimum: 1,
          maximum: 5,
        },
      },
      required: ["enabled", "quality"],
    },
    values: { enabled: true, quality: 2 },
  };

  it("rejects malformed schemas and values instead of exposing partial settings", async () => {
    const replies = [
      { ...response, schema: { ...response.schema, future: true } },
      { ...response, values: { enabled: true, quality: 9 } },
      { ...response, values: { enabled: true, quality: 2 ** 53 } },
    ];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      fetchFn: async () => jsonResponse(200, replies.shift()),
    });
    await expect(connection.api.packs.settings("pack")).rejects.toThrow(
      "pack settings response is malformed",
    );
    await expect(connection.api.packs.settings("pack")).rejects.toThrow(
      "pack settings response is malformed",
    );
    await expect(connection.api.packs.settings("pack")).rejects.toThrow(
      "pack settings response is malformed",
    );
  });

  it("surfaces read status and backend mutation errors", async () => {
    const replies = [
      jsonResponse(503, {}),
      jsonResponse(400, { error: "invalid-request", message: "quality must be at most 5" }),
    ];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      fetchFn: async () => replies.shift()!,
    });
    await expect(connection.api.packs.settings("pack")).rejects.toMatchObject({
      status: 503,
    });
    expect(
      await connection.api.packs
        .updateSettings("pack", { enabled: true, quality: 9 })
        .catch(requestFailureReason),
    ).toBeUndefined();
  });
});

describe("principal permissions transport", () => {
  it("throws a status-bearing error for a failed principal fetch", async () => {
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () =>
        jsonResponse(403, { error: "forbidden", message: "Operator required" }),
    });
    await expect(connection.api.identity.principals()).rejects.toMatchObject({
      status: 403,
      serverMessage: "Operator required",
    });
  });

  it("carries the server error string on a failed permission update", async () => {
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async () =>
        jsonResponse(404, {
          error: "unknown-principal",
          message: "Unknown principal",
        }),
    });
    await expect(
      connection.api.identity.permissions("missing", { edit: true }),
    ).rejects.toMatchObject({
      status: 404,
      code: "unknown-principal",
      serverMessage: "Unknown principal",
    });
  });
});

describe("local asset catalog and availability", () => {
  const digest = `blake3:${"a".repeat(64)}`;
  const other = `blake3:${"b".repeat(64)}`;
  const asset = {
    digest,
    name: "final.png",
    size: 17,
    mediaType: "image/png",
    virtualPath: "mounts/imports/final.png",
  };
  const observation = {
    id: "upload-1",
    asset,
    originalName: "original.png",
    kind: "media/image",
    origin: { kind: "upload" },
    project: "film",
    created: 123.5,
  };
  const entry = {
    asset,
    aliases: ["original.png", "final.png"],
    observations: [observation],
  };
  const harness = () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    let payload: unknown = { assets: [entry], cursor: "next/page" };
    let status = 200;
    const conn = new DinksterConnection({
      id: C0,
      project: "film",
      baseUrl: "http://native",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url, init) => {
        requests.push({ url: String(url), ...(init ? { init } : {}) });
        return jsonResponse(status, payload);
      },
    });
    return {
      conn,
      requests,
      reply: (value: unknown, code = 200) => {
        payload = value;
        status = code;
      },
    };
  };

  it("keeps unassigned file metadata and rejects malformed or foreign-project catalog responses", async () => {
    const { conn, reply } = harness();
    for (const payload of [
      null,
      {},
      { assets: [null] },
      { assets: [entry], cursor: 3 },
      { assets: [{ ...entry, aliases: [42] }] },
      { assets: [{ ...entry, asset: { ...asset, size: -1 } }] },
      ...[
        { project: "other" },
        { asset: { ...asset, digest: other } },
        { created: "yesterday" },
        { origin: { kind: 3 } },
      ].map((change) => ({
        assets: [{ ...entry, observations: [{ ...observation, ...change }] }],
      })),
    ]) {
      reply(payload);
      await expect(conn.listLocalAssets({ scope: "local" })).rejects.toThrow(
        "malformed",
      );
    }
    const unassigned = { ...observation, id: "retained-upload", project: "" };
    const retained = { ...entry, observations: [observation, unassigned] };
    reply({ assets: [retained] });
    expect(await conn.listLocalAssets({ scope: "local" })).toEqual({
      assets: [retained],
    });
    reply({}, 403);
    await expect(conn.listLocalAssets({ scope: "local" })).rejects.toThrow(
      "403",
    );
  });

  it("lists any project's outputs by its id, newest page first, ending on a null cursor", async () => {
    const { conn, requests, reply } = harness();
    const produced = {
      ...observation,
      id: "run-1",
      origin: { kind: "produced" },
      project: "music",
    };
    const row = { asset, aliases: ["final.png"], observations: [produced] };
    reply({ assets: [row], cursor: "page/2" });
    const first = await conn.listProjectOutputs("music", { limit: 6 });
    expect(requests.at(-1)?.url).toBe(
      "http://native/api/projects/music/outputs?limit=6",
    );
    expect(first).toEqual({
      assets: [{ asset, aliases: ["final.png"], observations: [produced] }],
      cursor: "page/2",
    });
    reply({ assets: [], cursor: null });
    expect(
      await conn.listProjectOutputs("music", { cursor: "page/2" }),
    ).toEqual({ assets: [] });
    expect(requests.at(-1)?.url).toBe(
      "http://native/api/projects/music/outputs?cursor=page%2F2",
    );
    // A row observed in another project, or a missing cursor, is not this project's answer.
    for (const payload of [
      { assets: [row] },
      ...["film", ""].map((project) => ({
        assets: [{ ...row, observations: [{ ...produced, project }] }],
        cursor: null,
      })),
    ]) {
      reply(payload);
      await expect(conn.listProjectOutputs("music")).rejects.toThrow(
        "malformed",
      );
    }
    reply({ error: "missing" }, 404);
    await expect(conn.listProjectOutputs("absent")).rejects.toThrow("404");
  });

  it("rechecks Trash locally without retiring a signed project's preview on local refusal", async () => {
    const trash = `trash:studio:${"b".repeat(32)}`;
    let localAccess = false;
    const { conn } = submitHarness((_url, init) => {
      const { scope, digests } = JSON.parse(String(init?.body));
      if (scope === "local" && !localAccess) return jsonResponse(403, { error: "capability-required" });
      return jsonResponse(200, { assets: digests.map((digest: string) => ({ digest, status: "available" })) });
    });
    const removed = conn.assetAuthority.observe(trash);
    const project = conn.assetAuthority.observe(digest).get();
    conn.assetAuthority.refresh();
    await vi.waitFor(() => expect(removed.get()).toBeUndefined());
    expect(conn.assetAuthority.observe(digest).get()).toBe(project);
    localAccess = true;
    conn.assetAuthority.refresh(true);
    await vi.waitFor(() => expect(removed.get()).toBeDefined());
  });

  it("checks each exact digest once without project, names, acquisition or writes", async () => {
    const { conn, requests, reply } = harness();
    reply({
      assets: [
        { digest: other, status: "missing" },
        { digest, status: "available" },
      ],
    });
    const signal = new AbortController().signal;
    expect(
      await conn.checkAssetAvailability([digest, other, digest], {
        scope: "local",
        signal,
      }),
    ).toEqual([
      { digest, status: "available" },
      { digest: other, status: "missing" },
    ]);
    expect([...new URL(requests[0]!.url).searchParams]).toEqual([
      ["scope", "local"],
      ["digest", digest],
      ["digest", other],
    ]);
    expect(requests[0]!.init).toEqual({ method: "GET", signal: expect.any(AbortSignal) });
    expect(requests[0]!.init!.signal).not.toBe(signal);
    expect(await conn.checkAssetAvailability([], { scope: "local" })).toEqual(
      [],
    );
    expect(requests).toHaveLength(1);
  });

  it("joins only pending reads of the same operation, permission and rendition", async () => {
    const { conn, requests, reply } = harness();
    const row = { digest, status: "available" };
    reply({ assets: [row], locations: [], locationsByDigest: {} });
    const reader = new AbortController();
    const local = (signal: AbortSignal) => conn.checkAssetAvailability([digest], { scope: "local", signal });
    const cancelled = local(reader.signal);
    const readers = Array.from({ length: 20 }, () => Promise.all([
      local(new AbortController().signal),
      conn.fetchAssetLocationDetails(digest),
      conn.fetchAssetLocationsBatch([digest]),
      conn.fetchAssetBlob(digest),
      conn.fetchAssetBlob(digest, undefined, "thumbnail"),
    ]));
    reply({ assets: [{ digest, status: "missing" }] });
    const library = conn.checkAssetAvailability([digest], { scope: "library" });
    reader.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(requests[0]!.init?.signal?.aborted).toBe(false);
    for (const [presence, paths, batch, bytes, thumbnail] of await Promise.all(readers)) {
      expect(presence).toEqual([row]);
      expect(paths).toEqual([]);
      expect(batch.get(digest)).toEqual([]);
      expect(bytes).toBeInstanceOf(Blob);
      expect(thumbnail).not.toBe(bytes);
    }
    expect(await library).toEqual([{ digest, status: "missing" }]);
    expect(requests).toHaveLength(6);
    expect(await local(new AbortController().signal)).toEqual([{ digest, status: "missing" }]);
    expect(requests).toHaveLength(7);
  });

  it("abandons the last reader immediately and rejects retired bodies even if transport ignores abort", async () => {
    const calls: { signal: AbortSignal; finish(response: Response): void }[] = [];
    const conn = new DinksterConnection({ id: C0, baseUrl: "http://native", clientId: "test",
      fetchFn: (_, init) => new Promise(resolve => calls.push({ signal: init!.signal!, finish: resolve })),
    });
    const controller = new AbortController();
    const first = conn.fetchAssetBlob(digest, controller.signal);
    controller.abort();
    const second = conn.fetchAssetBlob(digest);
    expect(calls[0]!.signal.aborted).toBe(true);
    conn.ingest({ type: "library_changed", kinds: ["revoke"] });
    const third = conn.fetchAssetBlob(digest);
    expect(calls).toHaveLength(3);
    for (const [index, call] of calls.entries()) call.finish(new Response(String(index)));
    await Promise.all([first, second].map(read => expect(read).rejects.toMatchObject({ name: "AbortError" })));
    expect(await (await third)?.text()).toBe("2");
  });

  it("keeps absent, duplicate, foreign and invalid availability replies distinct from missing bytes", async () => {
    const { conn, reply } = harness();
    for (const payload of [
      null,
      {},
      { assets: [] },
      { assets: [null] },
      { assets: [{ digest: other, status: "available" }] },
      { assets: [{ digest, status: "pending" }] },
      {
        assets: [
          { digest, status: "missing" },
          { digest, status: "available" },
        ],
      },
    ]) {
      reply(payload);
      await expect(
        conn.checkAssetAvailability([digest], { scope: "local" }),
      ).rejects.toThrow(/malformed|incomplete/);
    }
    for (const status of [401, 403, 404, 500]) {
      reply({}, status);
      await expect(
        conn.checkAssetAvailability([digest], { scope: "local" }),
      ).rejects.toThrow(String(status));
    }
  });
});

describe("asset name guesses", () => {
  it("decodes both candidate flavors, empty lists, future tiers, and sequential batches", async () => {
    const calls: string[][] = [];
    const names = Array.from({ length: 65 }, (_, i) => `asset-${i}`);
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { names: string[] };
        calls.push(body.names);
        return jsonResponse(200, {
          matches: body.names.map((query, i) => ({
            query,
            candidates: i
              ? []
              : [
                  {
                    digest: "blake3:a",
                    name: "local.png",
                    confidence: "path",
                    held: true,
                    virtualPath: "images/local.png",
                    mountId: "m",
                    size: 12,
                    mediaType: "image/png",
                  },
                  {
                    digest: "blake3:b",
                    name: "pack.bin",
                    confidence: "future-tier",
                    held: false,
                    declaredBy: ["pack.one"],
                    kind: "model",
                  },
                ],
          })),
        });
      },
    });
    const matches = await connection.guessAssets(names);
    expect(calls.map((call) => call.length)).toEqual([64, 1]);
    expect(matches.map((match) => match.query)).toEqual(names);
    expect(matches[0]!.candidates).toEqual([
      expect.objectContaining({
        confidence: "path",
        virtualPath: "images/local.png",
        held: true,
        size: 12,
      }),
      expect.objectContaining({
        confidence: "other",
        declaredBy: ["pack.one"],
        held: false,
        kind: "model",
      }),
    ]);
    expect(matches[1]!.candidates).toEqual([]);
  });

  it("decodes digest confidence and sends only canonical hints belonging to each batch", async () => {
    const calls: Array<{
      names: string[];
      digestHints?: Record<string, string>;
    }> = [];
    const names = Array.from({ length: 65 }, (_, i) => `asset-${i}`);
    const upper = `blake3:${"A".repeat(64)}`;
    const lower = `blake3:${"b".repeat(64)}`;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          names: string[];
          digestHints?: Record<string, string>;
        };
        calls.push(body);
        return jsonResponse(200, {
          matches: body.names.map((query) => ({
            query,
            candidates:
              query === "asset-0"
                ? [
                    {
                      digest: lower,
                      name: "renamed.bin",
                      confidence: "digest",
                      held: true,
                      virtualPath: "models/renamed.bin",
                    },
                  ]
                : [],
          })),
        });
      },
    });

    const matches = await connection.guessAssets(names, {
      "asset-0": upper,
      "asset-64": lower,
      "asset-1": "sha256:" + "c".repeat(64),
      "asset-2": "blake3:short",
      unknown: `blake3:${"d".repeat(64)}`,
    });

    expect(calls).toEqual([
      {
        names: names.slice(0, 64),
        project: "default",
        digestHints: { "asset-0": upper.toLowerCase() },
      },
      {
        names: names.slice(64),
        project: "default",
        digestHints: { "asset-64": lower },
      },
    ]);
    expect(matches[0]!.candidates[0]?.confidence).toBe("digest");
  });
});

/** Two chained std.math.add_ints; no output node, so scope must be partial. */
const CHAIN_DOC = {
  format: "dinkster-workflow",
  formatVersion: 1,
  lineage: "lineage-dinkster-test",
  root: "g0",
  graphs: {
    g0: {
      id: "g0",
      name: "root",
      nodes: {
        n0: { id: "n0", type: "std.math.add_ints", values: { a: 3, b: 4 } },
        n1: { id: "n1", type: "std.math.add_ints", values: { b: 10 } },
      },
      links: {
        l2: {
          id: "l2",
          from: { node: "n0", port: "sum" },
          to: { node: "n1", port: "a" },
        },
      },
      nets: {},
      reroutes: {},
      nextOrdinal: 3,
    },
  },
  view: {
    graphs: {
      g0: {
        nodes: {
          n0: { position: { x: 0, y: 0 } },
          n1: { position: { x: 200, y: 0 } },
        },
      },
    },
  },
  meta: { title: "native chain" },
};

function chainArtifact(): CompileArtifact {
  const doc = loadDocument(CHAIN_DOC).document as WorkflowDocument;
  const result = compile({
    document: doc,
    revision: 1,
    resolve: liveRegistry.resolve,
    scope: {
      kind: "partial",
      targets: [{ instancePath: [], node: asNodeId("n1") }],
    },
    connection: C0,
    schemaHash: liveRegistry.hash,
  });
  if (!result.ok)
    throw new Error(
      `fixture compile failed: ${JSON.stringify(result.diagnostics)}`,
    );
  return result.artifact;
}

describe("promptToDinksterGraph", () => {
  it.each([
    ["native.value", "native.value", [], [], true],
    ["incoming.value", "native.value", [], [], true],
    ["native.value", "incoming.value", [], [], false],
    ["other.value", "native.value", [], [], false],
    ["list<incoming.value>", "list<native.value>", [], [], false],
    ["asset<incoming.value>", "asset<native.value>", [], [], false],
    ["asset<native.value>", "native.value", [], [], false],
    ["asset<native.value>", "native.value", ["native.value"], [], true],
    ["asset<incoming.value>", "native.value", ["incoming.value"], [], false],
    ["list<asset<native.value>>", "native.value", ["native.value"], [], false],
    [
      "list<asset<native.value>>",
      "native.value",
      ["native.value"],
      ["native.value"],
      true,
    ],
    [
      "list<asset<native.value>>",
      "list<native.value>",
      ["native.value"],
      [],
      true,
    ],
  ] as const)(
    "uses catalog acceptance for %s -> %s and refuses only affected runs",
    async (source, destination, assetDecoders, batchMerges, accepted) => {
      const payload = {
        dinkster: {
          version: "test",
          schemaWire: DINKSTER_SCHEMA_WIRE_VERSION,
          typeAcceptance: {
            atoms: {
              "native.value": ["native.value", "incoming.value"],
              "incoming.value": ["incoming.value"],
              "other.value": ["other.value"],
            },
            assetDecoders,
            batchMerges,
          },
        },
        nodes: {
          Source: {
            schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
            nodeType: "Source",
            body: [{ kind: "output", id: "value", type: concrete(source) }],
          },
          Sink: {
            schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
            nodeType: "Sink",
            body: [
              {
                kind: "input",
                id: "value",
                required: true,
                type: concrete(destination),
              },
            ],
          },
        },
      };
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "/selected",
        clientId: "catalog-acceptance",
        fetchFn: async (url) => {
          if (url !== "/selected/api/nodes")
            throw new Error(`Unexpected request ${url}`);
          return jsonResponse(200, payload);
        },
      });
      const effective = await connection.fetchSchemas();
      const loaded = loadDocument({
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "catalog-acceptance",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "root",
            nodes: {
              source: { id: "source", type: "Source", values: {} },
              sink: { id: "sink", type: "Sink", values: {} },
              independent: { id: "independent", type: "Source", values: {} },
            },
            links: {
              wire: {
                id: "wire",
                from: { node: "source", port: "value" },
                to: { node: "sink", port: "value" },
              },
            },
            nets: {},
            reroutes: {},
            nextOrdinal: 3,
          },
        },
        view: { graphs: { g0: { nodes: {} } } },
      });
      expect(loaded.document).toBeDefined();
      const document = loaded.document!;
      const resolve = documentResolver(document, effective.resolve);
      const solved = solveGraphTypes(document.graphs[document.root]!, resolve);
      expect([...solved.linkVerdicts.values()]).toEqual([
        accepted ? "ok" : "mismatch",
      ]);
      const mismatchCode =
        source.startsWith("list<") && !destination.startsWith("list<")
          ? "solve.listIntoScalar"
          : "solve.linkMismatch";
      expect(solved.diagnostics.map((problem) => problem.code)).toEqual(
        accepted ? [] : [mismatchCode],
      );
      expect(solved.diagnostics.map((problem) => problem.severity)).toEqual(
        accepted ? [] : ["error"],
      );
      for (const graphFeatures of [[], ["regions"]]) {
        const run = (target: string) =>
          compile({
            document,
            revision: 1,
            resolve,
            connection: C0,
            schemaHash: effective.hash,
            scope: {
              kind: "partial",
              targets: [{ instancePath: [], node: asNodeId(target) }],
            },
            graphFeatures,
          });
        const affected = run("sink");
        expect(affected.ok, JSON.stringify(affected)).toBe(accepted);
        if (!affected.ok)
          expect(
            affected.diagnostics.some(
              (problem) =>
                problem.code ===
                (mismatchCode === "solve.linkMismatch"
                  ? "compile.inputTypeMismatch"
                  : mismatchCode),
            ),
          ).toBe(true);
        expect(run("independent").ok).toBe(true);
        expect(
          compile({
            document,
            revision: 1,
            resolve,
            connection: C0,
            schemaHash: effective.hash,
            scope: { kind: "full" },
            graphFeatures,
          }).ok,
        ).toBe(accepted);
      }
    },
  );

  it.each([
    ["incoming.value", "native.value", [], [], true],
    ["native.value", "native.value", [], [], true],
    ["native.value", "incoming.value", [], [], false],
    ["list<incoming.value>", "list<native.value>", [], [], false],
    ["asset<incoming.value>", "asset<native.value>", [], [], false],
    ["asset<native.value>", "native.value", ["native.value"], [], true],
    ["asset<native.value>", "native.value", [], [], false],
    [
      "list<asset<native.value>>",
      "native.value",
      ["native.value"],
      ["native.value"],
      false,
    ],
    [
      "list<asset<native.value>>",
      "list<native.value>",
      ["native.value"],
      [],
      true,
    ],
    ["list<asset<native.value>>", "list<native.value>", [], [], false],
    ["list<incoming.value>", "list<incoming.value>", [], [], true],
  ] as const)(
    "keeps generic admission directional for %s -> %s and isolates nested refusals",
    async (sourceType, admittedType, assetDecoders, batchMerges, permitted) => {
      const variable = { kind: "variable", templateId: "T" };
      const constrained = admittedType.startsWith("list<")
        ? {
            kind: "list",
            element: { ...variable, allowed: [admittedType.slice(5, -1)] },
          }
        : { ...variable, allowed: [admittedType] };
      const schema = (nodeType: string, body: unknown[]) => ({
        schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
        nodeType,
        body,
      });
      const input = (type: unknown) => ({
        kind: "input",
        id: "value",
        required: true,
        type,
      });
      const output = (type: unknown) => ({ kind: "output", id: "value", type });
      const connection = new DinksterConnection({
        id: C0,
        baseUrl: "/selected",
        clientId: "generic-acceptance",
        fetchFn: async () =>
          jsonResponse(200, {
            dinkster: {
              version: "test",
              schemaWire: DINKSTER_SCHEMA_WIRE_VERSION,
              typeAcceptance: {
                atoms: {
                  "native.value": ["native.value", "incoming.value"],
                  "incoming.value": ["incoming.value"],
                  "other.value": ["other.value"],
                },
                assetDecoders,
                batchMerges,
              },
            },
            nodes: {
              Source: schema("Source", [output(concrete(sourceType))]),
              Other: schema("Other", [output(concrete("other.value"))]),
              Relay: schema("Relay", [input(variable), output(variable)]),
              Admit: schema("Admit", [input(constrained), output(constrained)]),
            },
          }),
      });
      const effective = await connection.fetchSchemas();
      const node = (id: string, type: string) => ({ id, type, values: {} });
      const wire = (id: string, from: string, to: string) => ({
        id,
        from: { node: from, port: "value" },
        to: { node: to, port: "value" },
      });
      const loaded = loadDocument({
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "generic-acceptance",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "root",
            nodes: {
              source: node("source", "Source"),
              other: node("other", "Other"),
              accepted: node("accepted", "#outer"),
              refused: node("refused", "#outer"),
            },
            links: {
              acceptWire: wire("acceptWire", "source", "accepted"),
              refuseWire: wire("refuseWire", "other", "refused"),
            },
            nets: {},
            reroutes: {},
            nextOrdinal: 4,
          },
          outer: {
            id: "outer",
            name: "outer",
            nodes: { nested: node("nested", "#inner") },
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 1,
            boundary: {
              body: [
                {
                  kind: "input",
                  id: "value",
                  binds: { kind: "port", node: "nested", port: "value" },
                },
              ],
            },
          },
          inner: {
            id: "inner",
            name: "inner",
            nodes: {
              relay: node("relay", "Relay"),
              admit: node("admit", "Admit"),
            },
            links: { internal: wire("internal", "relay", "admit") },
            nets: {},
            reroutes: {},
            nextOrdinal: 2,
            boundary: {
              body: [
                {
                  kind: "input",
                  id: "value",
                  binds: { kind: "port", node: "relay", port: "value" },
                },
              ],
            },
          },
        },
        view: {
          graphs: {
            g0: { nodes: {} },
            outer: { nodes: {} },
            inner: { nodes: {} },
          },
        },
      });
      expect(loaded.document, JSON.stringify(loaded)).toBeDefined();
      const document = loaded.document!;
      const resolve = documentResolver(document, effective.resolve);
      for (const accepted of [true, false]) {
        const admitted = accepted && permitted;
        const instancePath = [
          asNodeId(accepted ? "accepted" : "refused"),
          asNodeId("nested"),
        ];
        const solved = solveOccurrenceTypes(
          document,
          resolve,
          "inner",
          instancePath,
        )!;
        expect(
          canonicalTypeIdOf(
            solved.portTypeOf(asNodeId("relay"), "output", "value")!,
          ),
        ).toBe(accepted ? sourceType : "other.value");
        expect([...solved.linkVerdicts.values()]).toEqual([
          admitted ? "ok" : "mismatch",
        ]);
        if (admitted)
          expect(
            canonicalTypeIdOf(
              solved.portTypeOf(asNodeId("admit"), "output", "value")!,
            ),
          ).toBe(admittedType);
        for (const graphFeatures of [[], ["regions"]]) {
          const result = compile({
            document,
            revision: 1,
            resolve,
            connection: C0,
            schemaHash: effective.hash,
            graphFeatures,
            scope: {
              kind: "partial",
              targets: [{ instancePath, node: asNodeId("admit") }],
            },
          });
          expect(result.ok, JSON.stringify(result)).toBe(admitted);
          const mismatchCode =
            !accepted && admittedType.startsWith("list<")
              ? "solve.scalarIntoList"
              : "compile.inputTypeMismatch";
          if (!result.ok)
            expect(
              result.diagnostics
                .filter((problem) => problem.code === mismatchCode)
                .map((problem) => problem.anchor?.occurrence),
            ).toEqual([{ instancePath, node: "admit" }]);
        }
      }
    },
  );

  it("lowers heterogeneous compiler outputs without reconstructing the static catalog order", () => {
    const output = (id: string, type: string) => ({
      kind: "output",
      id,
      type: { kind: "concrete", types: [type] },
    });
    const effective = buildDinksterRegistry(C0, {
      dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      nodes: {
        Source: {
          schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
          nodeType: "Source",
          body: [output("caption", "core.str"), output("total", "INT")],
        },
        Sink: {
          schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
          nodeType: "Sink",
          body: [
            {
              kind: "input",
              id: "text",
              required: true,
              type: { kind: "concrete", types: ["core.str"] },
            },
            {
              kind: "input",
              id: "count",
              required: true,
              type: { kind: "concrete", types: ["INT"] },
            },
          ],
        },
      },
    });
    const loaded = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "effective-output-ids",
      root: "g0",
      graphs: {
        g0: {
          id: "g0",
          name: "root",
          nodes: {
            source: { id: "source", type: "Source", values: {} },
            sink: { id: "sink", type: "Sink", values: {} },
          },
          links: {
            text: {
              id: "text",
              from: { node: "source", port: "caption" },
              to: { node: "sink", port: "text" },
            },
            count: {
              id: "count",
              from: { node: "source", port: "total" },
              to: { node: "sink", port: "count" },
            },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 2,
        },
      },
      view: { graphs: { g0: { nodes: {} } } },
    });
    expect(loaded.document).toBeDefined();
    const compiled = compile({
      document: loaded.document!,
      revision: 1,
      resolve: effective.resolve,
      scope: {
        kind: "partial",
        targets: [{ instancePath: [], node: asNodeId("sink") }],
      },
      connection: C0,
      schemaHash: effective.hash,
    });
    expect(
      compiled.ok,
      JSON.stringify(!compiled.ok && compiled.diagnostics),
    ).toBe(true);
    if (!compiled.ok) throw new Error("unreachable");
    expect(compiled.artifact.prompt.source?.outputIds).toEqual([
      "caption",
      "total",
    ]);
    expect(compiled.artifact.prompt.sink?.inputs).toEqual({
      text: ["source", 0],
      count: ["source", 1],
    });
    for (const declared of [
      [output("placeholder", "INT")],
      [output("total", "INT"), output("caption", "core.str")],
    ]) {
      const catalog = buildDinksterRegistry(C0, {
        dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
        nodes: {
          Source: {
            schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
            nodeType: "Source",
            body: declared,
          },
        },
      });
      const native = promptToDinksterGraph(
        compiled.artifact.prompt,
        catalog.resolve,
      );
      expect(native.ok).toBe(true);
      if (!native.ok) throw new Error("unreachable");
      expect(native.graph.nodes.sink).toEqual({
        nodeType: "Sink",
        inputs: {
          text: { $link: { node: "source", output: "caption" } },
          count: { $link: { node: "source", output: "total" } },
        },
      });
      expect(native.graph.nodes.source).toEqual({
        nodeType: "Source",
        inputs: {},
      });
    }
  });

  it("converts literals as-is and links by producer output ID", () => {
    const prompt: Prompt = {
      n0: { class_type: "std.math.add_ints", inputs: { a: 3, b: 4 } },
      n1: { class_type: "std.math.add_ints", inputs: { a: ["n0", 0], b: 10 } },
    };
    const result = promptToDinksterGraph(prompt, registry.resolve);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.graph).toEqual({
      nodes: {
        n0: { nodeType: "std.math.add_ints", inputs: { a: 3, b: 4 } },
        n1: {
          nodeType: "std.math.add_ints",
          inputs: { a: { $link: { node: "n0", output: "sum" } }, b: 10 },
        },
      },
    });
  });

  it.each([
    { count: undefined, members: [] },
    { count: undefined, members: ["left", "right"] },
    { count: 2, members: ["0", "1"] },
  ])(
    "lowers output group members $members with count $count by canonical ID",
    ({ count, members }) => {
      const dynamicRegistry = buildDinksterRegistry(C0, {
        dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
        nodes: {
          Splitter: {
            schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
            nodeType: "Splitter",
            body: [
              ...(count === undefined
                ? []
                : [
                    {
                      kind: "input",
                      id: "count",
                      required: true,
                      type: { kind: "concrete", types: ["INT"] },
                    },
                  ]),
              {
                kind: "output",
                id: "before",
                type: { kind: "concrete", types: ["INT"] },
              },
              {
                kind: "group",
                id: "parts",
                minMembers: 1,
                value: {
                  kind: "output",
                  id: "part",
                  type: { kind: "concrete", types: ["INT"] },
                },
                ...(count === undefined
                  ? { keys: { named: ["left", "right"] }, grows: "link" }
                  : {
                      keys: { numbered: { prefix: "", start: 0, pad: 0 } },
                      grows: { count: "count" },
                      maxMembers: 4,
                    }),
              },
              {
                kind: "output",
                id: "after",
                type: { kind: "concrete", types: ["INT"] },
              },
            ],
          },
        },
      });
      expect(dynamicRegistry.diagnostics).toEqual([]);
      const resolve = (type: string) =>
        dynamicRegistry.resolve(type) ?? registry.resolve(type);
      const loaded = loadDocument({
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "manual-output-group",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "root",
            nodes: {
              source: {
                id: "source",
                type: "Splitter",
                values: count === undefined ? {} : { count },
                ...(count === undefined
                  ? { dynamic: { parts: { members } } }
                  : {}),
              },
              sink: { id: "sink", type: "std.math.add_ints", values: { b: 0 } },
            },
            links: {
              l0: {
                id: "l0",
                from: { node: "source", port: "after" },
                to: { node: "sink", port: "a" },
              },
              ...(members.length === 0
                ? {}
                : {
                    l1: {
                      id: "l1",
                      from: { node: "source", port: `parts.${members[1]}` },
                      to: { node: "sink", port: "b" },
                    },
                  }),
            },
            nets: {},
            reroutes: {},
            nextOrdinal: 2,
          },
        },
        view: { graphs: { g0: { nodes: {} } } },
      });
      expect(loaded.document, JSON.stringify(loaded.diagnostics)).toBeDefined();
      const compiled = compile({
        document: loaded.document!,
        revision: 1,
        resolve,
        scope: {
          kind: "partial",
          targets: [{ instancePath: [], node: asNodeId("sink") }],
        },
        connection: C0,
        schemaHash: dynamicRegistry.hash,
      });
      expect(
        compiled.ok,
        JSON.stringify(!compiled.ok && compiled.diagnostics),
      ).toBe(true);
      if (!compiled.ok) throw new Error("unreachable");
      expect(compiled.artifact.prompt.source).toEqual({
        class_type: "Splitter",
        inputs: count === undefined ? {} : { count },
        outputIds: [
          "before",
          ...members.map((member) => `parts.${member}`),
          "after",
        ],
        ...(count !== undefined || members.length > 0
          ? { outputMembers: { parts: members } }
          : {}),
      });
      expect(compiled.artifact.prompt.sink?.inputs.a).toEqual([
        "source",
        members.length + 1,
      ]);
      const native = promptToDinksterGraph(compiled.artifact.prompt, resolve);
      expect(native.ok, JSON.stringify(!native.ok && native.diagnostics)).toBe(
        true,
      );
      if (!native.ok) throw new Error("unreachable");
      expect(native.graph.nodes.sink).toMatchObject({
        inputs: {
          a: { $link: { node: "source", output: "after" } },
          b:
            members.length === 0
              ? 0
              : { $link: { node: "source", output: `parts.${members[1]}` } },
        },
      });
    },
  );

  it("diagnoses links to missing producers and undeclared output indices", () => {
    const prompt: Prompt = {
      n1: {
        class_type: "std.math.add_ints",
        inputs: { a: ["ghost", 0], b: ["n1", 7] },
      },
    };
    const result = promptToDinksterGraph(prompt, registry.resolve);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics).toHaveLength(2);
    expect(
      result.diagnostics.every((d) => d.code === "submit.unresolvedLink"),
    ).toBe(true);
  });

  it("preserves an AssetRef from document compile through native graph conversion", () => {
    const asset = {
      digest: "blake3:" + "b".repeat(64),
      name: "photo.webp",
      size: 1234,
      mediaType: "image/webp",
      virtualPath: "",
    };
    const assetRegistry = buildDinksterRegistry(C0, {
      dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      nodes: {
        "comfy.LoadImage": {
          schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
          nodeType: "comfy.LoadImage",
          idempotent: false,
          body: [
            {
              kind: "input",
              id: "image",
              required: true,
              type: { kind: "concrete", types: ["ASSET"] },
              widget: { type: "ASSET", accept: ["image/webp"] },
            },
          ],
        },
      },
    });
    const raw = structuredClone(CHAIN_DOC) as any;
    raw.graphs.g0.nodes = {
      image: { id: "image", type: "comfy.LoadImage", values: { image: asset } },
    };
    raw.graphs.g0.links = {};
    raw.view.graphs.g0.nodes = { image: { position: { x: 0, y: 0 } } };
    const loaded = loadDocument(raw);
    expect(loaded.document).toBeDefined();
    const doc = loaded.document!;
    const compiled = compile({
      document: doc,
      revision: 1,
      resolve: assetRegistry.resolve,
      scope: {
        kind: "partial",
        targets: [{ instancePath: [], node: asNodeId("image") }],
      },
      connection: C0,
      schemaHash: assetRegistry.hash,
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error("unreachable");
    const native = promptToDinksterGraph(
      compiled.artifact.prompt,
      assetRegistry.resolve,
    );
    expect(native.ok).toBe(true);
    if (!native.ok) throw new Error("unreachable");
    const imageNode = native.graph.nodes["image"]!;
    expect(
      "region" in imageNode ? undefined : imageNode.inputs["image"],
    ).toEqual(asset);
  });
});

describe("targetsForArtifact", () => {
  it("selects output-node runtime ids for full scope", () => {
    const prompt: Prompt = {
      a: { class_type: "std.math.add_ints", inputs: {} }, // idempotent -> not output
      b: { class_type: "test.types", inputs: {} }, // non-idempotent -> output
    };
    const artifact = { prompt } as unknown as CompileArtifact;
    expect(targetsForArtifact(artifact, registry.resolve)).toEqual(["b"]);
  });
});

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------

function submitHarness(
  respond: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
  project?: string,
  jobIdFactory = () => "job-fixed",
) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    requests.push({ url, ...(init ? { init } : {}) });
    const res = await respond(url, init);
    if (!res) throw new Error(`unexpected fetch: ${url}`);
    return res;
  };
  const conn = new DinksterConnection({
    id: C0,
    baseUrl: "http://test",
    clientId: "cid",
    fetchFn,
    jobIdFactory,
    ...(project !== undefined ? { project } : {}),
  });
  return { conn, requests };
}

const nodesRoute = (url: string): Response | undefined =>
  url.includes("/api/nodes") ? jsonResponse(200, liveNodesPayload) : undefined;

describe("library storage accounting", () => {
  const status = {
    temporaryBytes: 37,
    vaultBytes: 513,
    adoptedBytes: 299,
    reclaimableBytes: null,
    collectionEnabled: false,
    blocked: ["owner_completeness_unknown"],
    policyAvailable: true,
    limitBytes: 8193,
  };

  it("preserves unknown sizes and unavailable policy instead of inventing zero or unlimited", async () => {
    let body: unknown = status;
    const { conn, requests } = submitHarness(() => jsonResponse(200, body));
    expect(await conn.api.storageCleanup.status()).toEqual(status);
    expect(requests[0]!.url).toBe("http://test/api/library/storage");
    expect(requests[0]!.init!.cache).toBe("no-store");
    body = {
      ...status,
      policyAvailable: false,
      limitBytes: null,
      vaultBytes: null,
    };
    expect(await conn.api.storageCleanup.status()).toEqual(body);
    for (const invalid of [
      { ...status, vaultBytes: -1 },
      { ...status, temporaryBytes: undefined },
      { ...status, limitBytes: 0 },
      { ...status, policyAvailable: false },
      { ...status, blocked: [false] },
    ]) {
      body = invalid;
      await expect(conn.api.storageCleanup.status()).rejects.toThrow("malformed");
    }
  });

  it("returns cleanup totals and ownership refusals without replaying a failed clear", async () => {
    let body: unknown = {
      collectionEnabled: true,
      blocked: [],
      reclaimedBytes: 113,
      reclaimedFiles: 2,
    };
    let code = 200;
    const { conn, requests } = submitHarness(() => jsonResponse(code, body));
    expect(await conn.api.storageCleanup.clear()).toEqual(body);
    expect(requests[0]!.url).toBe("http://test/api/library/storage/clear");
    expect(requests[0]!.init!.method).toBe("POST");
    expect(JSON.parse(requests[0]!.init!.body as string)).toEqual({});
    code = 409;
    body = {
      collectionEnabled: false,
      blocked: ["owner_completeness_unknown"],
      reclaimedBytes: 0,
      reclaimedFiles: 0,
    };
    expect(await conn.api.storageCleanup.clear()).toEqual(body);
    for (const invalid of [
      { ...(body as object), reclaimedBytes: -1 },
      { ...(body as object), reclaimedFiles: 1.5 },
      { ...(body as object), blocked: [] },
      { ...(body as object), collectionEnabled: true },
    ]) {
      body = invalid;
      await expect(conn.api.storageCleanup.clear()).rejects.toThrow("malformed");
    }
    code = 503;
    const count = requests.length;
    await expect(conn.api.storageCleanup.clear()).rejects.toThrow("503");
    expect(requests).toHaveLength(count + 1);
  });

  it("requires an exact policy acknowledgment and does not replay failed writes", async () => {
    let body: unknown = { limitBytes: 8193, collectionEnabled: false };
    let code = 200;
    const { conn, requests } = submitHarness(() => jsonResponse(code, body));
    await conn.api.storageCleanup.policy(8193);
    expect(requests[0]!.url).toBe("http://test/api/library/storage/policy");
    expect(JSON.parse(requests[0]!.init!.body as string)).toEqual({
      limitBytes: 8193,
    });
    body = { limitBytes: null, collectionEnabled: false };
    await conn.api.storageCleanup.policy(null);
    await expect(conn.api.storageCleanup.policy(8193)).rejects.toThrow(
      "differs",
    );
    body = { limitBytes: 8193, collectionEnabled: true };
    await expect(conn.api.storageCleanup.policy(8193)).rejects.toThrow(
      "differs",
    );
    code = 403;
    body = { error: "operator-required", message: "Operator permission denied" };
    await expect(conn.api.storageCleanup.policy(8193)).rejects.toMatchObject({
      status: 403, code: "operator-required", serverMessage: "Operator permission denied",
    });
    code = 409;
    body = { error: "cleanup-policy-changed", message: "Read the policy again" };
    await expect(conn.api.storageCleanup.policy(null)).rejects.toMatchObject({
      status: 409, code: "cleanup-policy-changed", serverMessage: "Read the policy again",
    });
    const count = requests.length;
    for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(conn.api.storageCleanup.policy(invalid)).rejects.toThrow(
        "positive safe integer",
      );
    }
    expect(requests).toHaveLength(count);
  });
});

describe("result asset offers", () => {
  const a = `blake3:${"a".repeat(64)}`;
  const b = `blake3:${"b".repeat(64)}`;
  const request = { scope: "team/one" };

  it("reads sealed terminal offers with exact client, job, attempt and publication identities", async () => {
    const output = {
      token: "a".repeat(32),
      scope: request.scope,
      jobRef: "job/ref",
      attemptId: 2,
      nodeId: "loop[3]",
      outputId: "images",
      publication: 7,
      digests: [a, b],
      complete: true,
    };
    const artifact = {
      ...output,
      token: "b".repeat(32),
      outputId: undefined,
      artifact: {
        nodeId: output.nodeId,
        index: 0,
        digest: b,
        name: "saved.png",
        size: 19,
        mediaType: "image/png",
        virtualPath: "outputs/saved.png",
      },
      digests: [b],
    };
    const wire = {
      scope: request.scope,
      jobRef: output.jobRef,
      attemptId: 2,
      state: "completed",
      complete: true,
      identity: { clientId: "cid", jobId: "j1" },
      resultOffers: { [output.nodeId]: { images: output } },
      artifacts: [artifact],
    };
    const { conn, requests } = submitHarness(() => jsonResponse(200, wire));
    expect(
      await conn.fetchTerminalResultAssets(output.jobRef, "j1", request.scope),
    ).toEqual({
      scope: request.scope,
      jobRef: output.jobRef,
      attemptId: 2,
      state: "completed",
      complete: true,
      offers: [
        output,
        {
          token: artifact.token,
          scope: request.scope,
          jobRef: output.jobRef,
          attemptId: 2,
          nodeId: output.nodeId,
          publication: 7,
          digests: [b],
          complete: true,
          artifact: artifact.artifact,
        },
      ],
    });
    expect(requests[0]!.url).toBe(
      "http://test/api/library/terminal-results/job%2Fref?scope=team%2Fone",
    );
    expect(requests[0]!.init?.cache).toBe("no-store");
    const history = {
      runId: output.jobRef, jobRef: output.jobRef, jobId: "j1", clientId: "old-browser",
      scope: request.scope, attemptId: 2, state: "completed" as const, priority: 0,
      submittedAt: 1, finishedAt: 2, executed: 1, cached: 0, skipped: 0,
    };
    const { conn: retained } = submitHarness(() => jsonResponse(200, {
      ...wire, identity: { clientId: history.clientId, jobId: history.jobId },
    }));
    await expect(retained.fetchHistoryResultAssets(history)).resolves.toMatchObject({ attemptId: 2, offers: [output, expect.anything()] });
    const { attemptId: _attemptId, ...unstamped } = history;
    for (const changed of [
      { ...history, attemptId: 1 },
      unstamped,
      { ...history, state: "failed" as const },
      { ...history, clientId: "wrong-browser" },
      { ...history, scope: "wrong-scope" },
      { ...history, jobId: "wrong-job" },
    ]) await expect(retained.fetchHistoryResultAssets(changed)).rejects.toThrow();
    for (const mismatch of [
      { scope: "foreign" },
      { jobRef: "foreign" },
      { attemptId: 3 },
      { state: "running" },
      { identity: { clientId: "other", jobId: "j1" } },
      { identity: { clientId: "cid", jobId: "other" } },
      { resultOffers: { foreign: { images: output } } },
      { resultOffers: { [output.nodeId]: { other: output } } },
      {
        resultOffers: {
          [output.nodeId]: { images: { ...output, complete: false } },
        },
      },
      { artifacts: [{ ...artifact, token: output.token }] },
      {
        artifacts: [
          { ...artifact, artifact: { ...artifact.artifact, index: 1 } },
        ],
      },
      { artifacts: null },
      { artifacts: undefined },
      { complete: undefined },
      { state: "failed" },
    ]) {
      const { conn: invalid } = submitHarness(() =>
        jsonResponse(200, { ...wire, ...mismatch }),
      );
      await expect(
        invalid.fetchTerminalResultAssets(output.jobRef, "j1", request.scope),
      ).rejects.toThrow("Terminal result assets");
    }
    const { conn: partial } = submitHarness(() =>
      jsonResponse(200, {
        ...wire,
        complete: false,
        state: "failed",
        artifacts: null,
      }),
    );
    expect(
      await partial.fetchTerminalResultAssets(
        output.jobRef,
        "j1",
        request.scope,
      ),
    ).toMatchObject({ complete: false, offers: [output] });
    const { conn: missing } = submitHarness(() =>
      jsonResponse(404, { available: false }),
    );
    expect(
      await missing.fetchTerminalResultAssets(
        output.jobRef,
        "j1",
        request.scope,
      ),
    ).toBeUndefined();
    const { conn: unavailable } = submitHarness(() => jsonResponse(503, {}));
    await expect(
      unavailable.fetchTerminalResultAssets(output.jobRef, "j1", request.scope),
    ).rejects.toThrow("failed: 503");
  });

  it("reads exact immutable output and artifact offers without substituting missing or malformed roots", async () => {
    const token = "0123456789abcdef".repeat(2);
    const base = {
      token,
      scope: request.scope,
      jobRef: "original-job",
      attemptId: 2,
      nodeId: "loop[3]/saved",
      publication: 7,
      digests: [a, b],
      complete: true,
    };
    const output = { ...base, outputId: "images" };
    const artifact = {
      ...base,
      artifact: {
        nodeId: base.nodeId,
        index: 3,
        digest: a,
        name: "saved.png",
        size: 19,
        mediaType: "image/png",
        virtualPath: "outputs/saved.png",
        preview: {
          digest: b,
          name: "poster.png",
          size: 5,
          mediaType: "image/png",
          virtualPath: `previews/${b.slice(7)}/poster.png`,
        },
      },
    };
    for (const offer of [output, artifact, { ...output, complete: false }]) {
      const { conn, requests } = submitHarness(() => jsonResponse(200, offer));
      expect(await conn.fetchResultAssetOffer(request.scope, token)).toEqual(
        offer,
      );
      expect(requests[0]!.url).toBe(
        `http://test/api/library/result-offers/${token}?scope=team%2Fone`,
      );
      expect(requests[0]!.init?.cache).toBe("no-store");
    }
    for (const offer of [
      { ...output, scope: "foreign" },
      { ...output, token: "f".repeat(32) },
      { ...output, token: `${token}\n` },
      { ...output, digests: [`${a}\n`, b] },
      { ...output, digests: [b, a] },
      { ...output, digests: undefined },
      { ...output, complete: undefined },
      { ...output, attemptId: 0 },
      { ...output, artifact: artifact.artifact },
      { ...artifact, digests: [a] },
      { ...artifact, artifact: { ...artifact.artifact, nodeId: "foreign" } },
    ]) {
      const { conn } = submitHarness(() => jsonResponse(200, offer));
      await expect(
        conn.fetchResultAssetOffer(request.scope, token),
      ).rejects.toThrow("Result asset offer");
    }
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(
      await missing.fetchResultAssetOffer(request.scope, token),
    ).toBeUndefined();
    const { conn: unavailable } = submitHarness(() => jsonResponse(503, {}));
    await expect(
      unavailable.fetchResultAssetOffer(request.scope, token),
    ).rejects.toThrow("failed: 503");
  });
});

const regionNodesPayload = currentNodesPayload({
  version: "test",
  graphFeatures: ["regions"],
});
const regionNodesRoute = (url: string): Response | undefined =>
  url.includes("/api/nodes")
    ? jsonResponse(200, regionNodesPayload)
    : undefined;
const placementNodesPayload = currentNodesPayload({
  version: "test",
  graphFeatures: ["placement"],
});
const placementNodesRoute = (url: string): Response | undefined =>
  url.includes("/api/nodes")
    ? jsonResponse(200, placementNodesPayload)
    : undefined;

describe("worker catalog", () => {
  it("reports a failed worker request by status", async () => {
    const { conn } = submitHarness((url) =>
      url.endsWith("/api/workers") ? jsonResponse(503, {}) : undefined,
    );
    await expect(conn.fetchWorkers()).rejects.toThrow(
      "GET /api/workers failed: 503",
    );
  });
});

describe("fetchSchemas wire contract", () => {
  it.each([undefined, "default", "p-film"])(
    "keeps schema requests in the configured project %s",
    async (project) => {
      const { conn, requests } = submitHarness(nodesRoute, project);
      await conn.fetchSchemas();
      expect(requests[0]?.url).toBe(
        `http://test/api/nodes${project === undefined ? "" : `?project=${project}`}`,
      );
    },
  );

  it("refuses a backend selecting another wire version", async () => {
    const { conn } = submitHarness((url) =>
      url.includes("/api/nodes")
        ? jsonResponse(200, {
            schemaVersion: 1,
            dinkster: { version: "incompatible", schemaWire: 4 },
            nodes: {},
          })
        : undefined,
    );
    await expect(conn.fetchSchemas()).rejects.toThrow(
      "schema wire version mismatch: this build decodes 2 through 3; the server encodes 4",
    );
    expect(conn.currentRegistry).toBeUndefined();
  });
});

describe("fetchSchemas payload validation (CL5)", () => {
  it("reuses an unchanged catalog after reconnect but replaces changed capabilities", async () => {
    let payload: DinksterNodesPayload = {
      ...regionNodesPayload,
      nodes: {},
      composing: true,
      epoch: 7,
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn: async () => jsonResponse(200, payload),
    });
    await expect(conn.fetchSchemas()).rejects.toMatchObject({
      name: "EngineNotReadyError",
      state: "starting",
    });
    expect(conn.currentRegistry).toBeUndefined();
    payload = { ...regionNodesPayload, epoch: 7 };
    const first = await conn.fetchSchemas();
    conn.invalidateExtensionSnapshotPair();
    expect(await conn.fetchSchemas()).toBe(first);
    payload = { ...regionNodesPayload, nodes: {}, composing: true, epoch: 8 };
    await expect(conn.fetchSchemas()).rejects.toMatchObject({
      name: "EngineNotReadyError",
      state: "starting",
    });
    expect(conn.currentRegistry).toBe(first);
    payload = { ...placementNodesPayload, epoch: 7 };
    const changed = await conn.fetchSchemas();
    expect(changed).not.toBe(first);
    expect(changed.graphFeatures).toEqual(["placement"]);
    expect(changed.epoch).toBe(7);
    payload = { ...placementNodesPayload, nodes: {}, epoch: 8 };
    expect((await conn.fetchSchemas()).schemas.size).toBe(0);
  });

  it("installs the serializer fixture with streaming policies intact", async () => {
    const exports = readJson("fixtures/dinkster-wire41.json") as Record<
      string,
      unknown
    >[];
    const payload = {
      schemaVersion: 1,
      dinkster: { version: "fixture", schemaWire: 2 },
      nodes: Object.fromEntries(
        exports.map((schema) => [
          schema["nodeType"],
          { ...schema, schemaVersion: 2 },
        ]),
      ),
    };
    const { conn } = submitHarness((url) =>
      url.includes("/api/nodes") ? jsonResponse(200, payload) : undefined,
    );
    const installed = await conn.fetchSchemas();
    expect(installed.schemas.size).toBe(4);
    expect(installed.resolve("test.stream_source")?.body[0]).toMatchObject({
      kind: "output",
      type: { kind: "stream", element: { kind: "concrete", name: "IMAGE" } },
    });
    expect(installed.resolve("test.stream_sink")?.body[0]).toMatchObject({
      acceptsStream: true,
    });
    expect(installed.resolve("test.chunk_map")?.chunkSafe).toEqual({
      inputs: ["image"],
      outputs: ["image"],
    });
    expect(installed.resolve("test.scoped")?.chunkSafe).toEqual({
      inputs: ["image"],
      outputs: ["image"],
      applies: { operation: ["map"] },
    });
  });

  it("rejects a malformed nodes table instead of installing an empty registry", async () => {
    const { conn } = submitHarness((url) =>
      url.includes("/api/nodes")
        ? jsonResponse(200, {
            dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
            nodes: "bad",
          })
        : undefined,
    );
    await expect(conn.fetchSchemas()).rejects.toThrow(
      "malformed or unsupported",
    );
    expect(conn.currentRegistry).toBeUndefined();
  });

  it("a stale schema response cannot overwrite a fresher registry", async () => {
    const resolvers: ((res: Response) => void)[] = [];
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn: () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    });
    const stale = conn.fetchSchemas();
    const fresh = conn.fetchSchemas();
    resolvers[1]!(jsonResponse(200, liveNodesPayload)); // newest request resolves first
    const freshRegistry = await fresh;
    resolvers[0]!(
      jsonResponse(200, {
        dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
        nodes: {},
      }),
    ); // superseded response lands late
    // The superseded invocation must return the committed registry too: its
    // own decode is stale and would split compile state from submit state.
    expect(await stale).toBe(freshRegistry);
    expect(conn.currentRegistry).toBe(freshRegistry);
  });

  it("a superseded schema fetch failure is answered by the fresher fetch", async () => {
    const resolvers: ((res: Response) => void)[] = [];
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn: () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    });
    const stale = conn.fetchSchemas();
    const fresh = conn.fetchSchemas();
    resolvers[0]!(jsonResponse(503, {})); // superseded request fails
    resolvers[1]!(jsonResponse(200, liveNodesPayload));
    const freshRegistry = await fresh;
    expect(await stale).toBe(freshRegistry);
  });
});

describe("F0 atomic schema/snapshot pairing", () => {
  it("refetches both surfaces after a digest mismatch and never commits the mixed pair", async () => {
    const stale = await snapshotFixture("pack.stale");
    const fresh = await snapshotFixture("pack.fresh");
    let nodeFetches = 0;
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://native",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url) => {
        if (url.includes("/api/nodes")) {
          nodeFetches += 1;
          return jsonResponse(200, {
            ...liveNodesPayload,
            extensionSnapshotDigest:
              nodeFetches === 1 ? stale.digest : fresh.digest,
          });
        }
        return new Response(fresh.body, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const paired = await conn.fetchSchemas();
    expect(nodeFetches).toBe(2);
    expect(paired.extensionSnapshotPair?.digest).toBe(fresh.digest);
    expect(paired.extensionSnapshotPair?.snapshot.extensions[0]?.id).toBe(
      "pack.fresh",
    );
    expect(conn.currentRegistry).toBe(paired);
  });

  it.each([true, false])(
    "revokes custom-event authority on invalidation with a current pair: %s",
    async (hasCurrentPair) => {
      const fixture = await snapshotFixture("pack.old");
      let includePair = true;
      const conn = new DinksterConnection({
        id: C0,
        baseUrl: "http://native",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn: async (url) =>
          url.includes("/api/nodes")
            ? jsonResponse(200, {
                ...liveNodesPayload,
                ...(includePair
                  ? { extensionSnapshotDigest: fixture.digest }
                  : {}),
              })
            : new Response(fixture.body, { status: 200 }),
      });
      const received: NormalizedEvent[] = [];
      conn.onEvent((event) => {
        if (event.kind === "extensionEvent") received.push(event);
      });
      const event = {
        type: "node_event",
        jobId: "job",
        runId: "run",
        seq: 0,
        event: "pack.old.observed",
        pack: "pack.old",
        schemaVersion: 1,
        extensionSnapshotDigest: fixture.digest,
        data: { value: 1 },
      };
      await conn.fetchSchemas();
      conn.ingest(event);
      expect(received).toHaveLength(1);
      if (!hasCurrentPair) {
        includePair = false;
        await conn.fetchSchemas();
        expect(conn.currentRegistry?.extensionSnapshotPair).toBeUndefined();
      }
      conn.invalidateExtensionSnapshotPair();
      conn.ingest(event);
      expect(received).toHaveLength(1);
      includePair = true;
      await conn.fetchSchemas();
      conn.ingest(event);
      expect(received).toHaveLength(2);
    },
  );

  it("prevents an old-lifetime in-flight fetch from restoring the invalidated pair", async () => {
    const fixture = await snapshotFixture("pack.old");
    let nodeRequests = 0;
    let resolveOldNodes!: () => void;
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://native",
      clientId: "test",
      webSocketFactory: () => ({}) as WebSocketLike,
      fetchFn: async (url) => {
        if (url.includes("/api/nodes")) {
          nodeRequests += 1;
          if (nodeRequests === 2)
            await new Promise<void>((resolve) => {
              resolveOldNodes = resolve;
            });
          return jsonResponse(200, {
            ...liveNodesPayload,
            extensionSnapshotDigest: fixture.digest,
          });
        }
        return new Response(fixture.body, { status: 200 });
      },
    });
    await conn.fetchSchemas();
    const oldLifetimeFetch = conn.fetchSchemas();
    await vi.waitFor(() => expect(nodeRequests).toBe(2));
    conn.invalidateExtensionSnapshotPair();
    resolveOldNodes();
    await expect(oldLifetimeFetch).rejects.toThrow(
      "schema fetch invalidated by server reconnect",
    );
    expect(conn.currentRegistry?.extensionSnapshotPair).toBeUndefined();
    const received: NormalizedEvent[] = [];
    conn.onEvent((event) => {
      if (event.kind === "extensionEvent") received.push(event);
    });
    conn.ingest({
      type: "node_event",
      jobId: "job",
      seq: 0,
      event: "pack.old.observed",
      pack: "pack.old",
      schemaVersion: 1,
      extensionSnapshotDigest: fixture.digest,
      data: { value: 1 },
    });
    expect(received).toHaveLength(0);
  });

  it("pairs the snapshot without crypto.subtle (insecure LAN/tailnet origins)", async () => {
    // crypto.subtle is undefined outside secure contexts (plain HTTP on a
    // non-localhost host). The digest check must fall back to the
    // dependency-free SHA-256 instead of throwing "reading 'digest'".
    const fixture = await snapshotFixture("pack.insecure");
    const realCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", {
      getRandomValues: realCrypto.getRandomValues.bind(realCrypto),
    });
    try {
      const conn = new DinksterConnection({
        id: C0,
        baseUrl: "http://native",
        clientId: "test",
        webSocketFactory: () => ({}) as WebSocketLike,
        fetchFn: async (url) =>
          url.includes("/api/nodes")
            ? jsonResponse(200, {
                ...liveNodesPayload,
                extensionSnapshotDigest: fixture.digest,
              })
            : new Response(fixture.body, { status: 200 }),
      });
      const paired = await conn.fetchSchemas();
      expect(paired.extensionSnapshotPair?.digest).toBe(fixture.digest);
      expect(paired.extensionSnapshotPair?.snapshot.extensions[0]?.id).toBe(
        "pack.insecure",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("cancel ownership (CL7)", () => {
  it.each(["running", "cancelled", "completed", "failed"] as const)(
    "returns the actual %s outcome instead of inventing cancellation",
    async (state) => {
      const { conn } = submitHarness(() =>
        jsonResponse(200, { jobId: "j1", state, nodes: {} }),
      );
      const events: NormalizedEvent[] = [];
      conn.onEvent((event) => events.push(event));
      await expect(conn.cancel(ref("j1"))).resolves.toBe(state);
      expect(events.map((event) => event.kind)).toEqual(
        state === "running" ? [] : [state === "failed" ? "error" : state],
      );
    },
  );

  it("surfaces a failed cancel response instead of resolving", async () => {
    const { conn } = submitHarness(() => jsonResponse(500, {}));
    await expect(conn.cancel(ref("j1"))).rejects.toMatchObject({
      diagnostic: {
        code: "execution.cancel.http-500",
        data: { status: 500, code: "http-500", operation: "cancel" },
      },
    });
  });

  it.each([
    ["cancel", (conn: DinksterConnection) => conn.cancel(ref("j1"))],
    ["inspect", (conn: DinksterConnection) => conn.fetchJob("j1")],
    ["outputs", (conn: DinksterConnection) => conn.fetchJobOutputs("j1")],
  ] as const)(
    "preserves %s authorization denials in thrown diagnostics",
    async (operation, request) => {
      const { conn } = submitHarness(() =>
        jsonResponse(403, {
          error: "capability-required",
          message: `missing permission for ${operation}`,
          capability: operation === "cancel" ? "jobs:cancel" : "jobs:read",
          scope: "shared",
        }),
      );

      await expect(request(conn)).rejects.toMatchObject({
        diagnostic: {
          code: `execution.${operation}.capability-required`,
          message: `missing permission for ${operation}`,
          data: {
            status: 403,
            code: "capability-required",
            operation,
            scope: "shared",
          },
        },
      });
    },
  );
});

describe("read absence semantics (CL8)", () => {
  it("throws on 503 instead of reporting absence", async () => {
    const { conn } = submitHarness(() => jsonResponse(503, {}));
    await expect(conn.fetchAssetText("blake3:abc")).rejects.toThrow(
      "failed: 503",
    );
    await expect(conn.getLibraryRecord("id1", "local")).rejects.toThrow(
      "failed: 503",
    );
    await expect(conn.getHistoryRun("r1", "local")).rejects.toThrow(
      "failed: 503",
    );
    await expect(conn.fetchTemplateBody("pack", "tpl")).rejects.toThrow(
      "failed: 503",
    );
  });

  it("treats a malformed successful record body as a protocol error, not absence", async () => {
    const { conn } = submitHarness(() => jsonResponse(200, { nope: true }));
    await expect(conn.getLibraryRecord("id1", "local")).rejects.toThrow(
      "malformed response",
    );
    await expect(conn.getHistoryRun("r1", "local")).rejects.toThrow(
      "malformed response",
    );
  });
});

describe("fetchDiagnostics", () => {
  const problem = {
    carrier: "pack.old_node",
    from: "pack.old_node",
    caseIndex: 0,
    ref: "image",
    refKind: "input" as const,
    target: "pack.new_node",
    message: "input image is unavailable",
  };
  const compatSkip = {
    packId: "comfy",
    nodeId: "CreateList",
    reason:
      "V3 Autogrow input 'inputs' has unsupported nested dynamic marker COMFY_MATCHTYPE_V3",
  };

  it("decodes replacement problems and compat skips from one diagnostics snapshot", async () => {
    const { conn, requests } = submitHarness(() =>
      jsonResponse(200, {
        replacementProblems: [problem],
        compatSkips: [compatSkip],
      }),
    );
    expect(await conn.fetchDiagnostics()).toEqual({
      replacementProblems: [problem],
      compatSkips: [compatSkip],
      packInferenceUnavailable: [],
    });
    expect(requests[0]?.url).toBe("http://test/api/diagnostics");
  });

  it("returns an empty diagnostics snapshot for a non-ok response", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(404, { error: "not found" }),
    );
    expect(await conn.fetchDiagnostics()).toEqual({
      replacementProblems: [],
      compatSkips: [],
      packInferenceUnavailable: [],
    });
  });

  it("decodes packInferenceUnavailable rows, taking the pack id from each row", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(200, {
        packInferenceUnavailable: [
          {
            packId: "pack.degraded",
            reason:
              "No live native sampling worker (dinkster.ksampler) is registered.",
            entry: "sampler",
            worker: "dinkster.ksampler",
            providers: [
              {
                registry: "sampler",
                id: "euler",
                available: false,
                extra: "ignored",
              },
            ],
          },
        ],
      }),
    );
    expect(await conn.fetchDiagnostics()).toEqual({
      replacementProblems: [],
      compatSkips: [],
      packInferenceUnavailable: [
        {
          pack: "pack.degraded",
          reason:
            "No live native sampling worker (dinkster.ksampler) is registered.",
          entry: "sampler",
          worker: "dinkster.ksampler",
          providers: [{ registry: "sampler", id: "euler" }],
        },
      ],
    });
  });
});

describe("fetchCompositionFailures", () => {
  it("returns every failed pack from the process-lifetime snapshot", async () => {
    const { conn, requests } = submitHarness(() =>
      jsonResponse(200, {
        epoch: 8,
        packs: {
          ready: { state: "announced", epoch: 3 },
          waiting: { state: "pending" },
          removed: { state: "removed", epoch: 7 },
          compat: { state: "failed", error: "worker exited", future: true },
          generation: {
            state: "failed",
            error: "schema-only nodes have no provider",
          },
        },
        future: true,
      }),
    );

    await expect(conn.fetchCompositionFailures()).resolves.toEqual([
      { pack: "compat", error: "worker exited" },
      { pack: "generation", error: "schema-only nodes have no provider" },
    ]);
    expect(requests[0]?.url).toBe("http://test/api/composition");
  });

  it("returns an authoritative empty list after failures heal", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(200, {
        epoch: 9,
        packs: { compat: { state: "announced", epoch: 9 } },
      }),
    );
    await expect(conn.fetchCompositionFailures()).resolves.toEqual([]);
  });

  it("keeps unavailable and older-backend responses non-authoritative", async () => {
    const absent = submitHarness(() => jsonResponse(404, {})).conn;
    const unreachable = submitHarness(() => undefined).conn;
    await expect(absent.fetchCompositionFailures()).resolves.toBeUndefined();
    await expect(
      unreachable.fetchCompositionFailures(),
    ).resolves.toBeUndefined();
  });
});

describe("submit", () => {
  it("submits repeating seed field readers without losing their shared binding", async () => {
    const { conn, requests } = submitHarness(
      (url, init) =>
        regionNodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(202, {
              clientId: "cid",
              jobId: "job-fixed",
              state: "queued",
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const artifact: CompileArtifact = {
      ...chainArtifact(),
      schemaHash: buildDinksterRegistry(C0, regionNodesPayload).hash,
      dinksterTargets: ["rounds"],
      dinksterGraph: {
        nodes: {
          rounds: {
            region: {
              kind: "repeat",
              ports: { times: concrete("INT") },
              countPort: "times",
              inputs: { times: 3 },
              body: {
                nodes: {
                  seed: {
                    nodeType: "Seed",
                    inputs: {
                      seed: {
                        $link: { node: "$seeds", output: "shared-seed" },
                      },
                    },
                  },
                  reader: {
                    nodeType: "std.math.add_ints",
                    inputs: {
                      a: { $link: { node: "$seeds", output: "shared-seed" } },
                      b: 7,
                    },
                  },
                },
                seedFields: {
                  "shared-seed": {
                    node: "seed",
                    nodeType: "Seed",
                    input: "seed",
                    value: 11,
                  },
                },
              },
              outputs: {
                result: { source: { node: "reader", output: "sum" } },
              },
            },
          },
        },
      },
    };
    const result = await conn.submit(artifact);
    expect(result.ok).toBe(true);
    const post = requests.find((request) => request.init?.method === "POST");
    expect(post).toBeDefined();
    const body = JSON.parse(post!.init!.body as string);
    expect(body.graph).toEqual(artifact.dinksterGraph);
  });

  it("refuses placement locally when capability is absent or a hinted node is not top-level", async () => {
    const unsupported = submitHarness(nodesRoute);
    await unsupported.conn.fetchSchemas();
    const unsupportedResult = await unsupported.conn.submit(chainArtifact(), {
      placement: { n0: "local" },
    });
    expect(unsupportedResult.ok).toBe(false);
    if (unsupportedResult.ok) throw new Error("unreachable");
    expect(unsupportedResult.diagnostics[0]?.code).toBe(
      "submit.placementUnsupported",
    );
    expect(
      unsupported.requests.some((request) => request.init?.method === "POST"),
    ).toBe(false);

    const invalid = submitHarness(placementNodesRoute);
    await invalid.conn.fetchSchemas();
    const invalidResult = await invalid.conn.submit(
      {
        ...chainArtifact(),
        schemaHash: buildDinksterRegistry(C0, placementNodesPayload).hash,
      },
      { placement: { "nested/body": "render-box" } },
    );
    expect(invalidResult.ok).toBe(false);
    if (invalidResult.ok) throw new Error("unreachable");
    expect(invalidResult.diagnostics[0]?.code).toBe("submit.placementInvalid");
    expect(
      invalid.requests.some((request) => request.init?.method === "POST"),
    ).toBe(false);

    for (const special of ["constructor", "toString", "__proto__"]) {
      const placement = Object.fromEntries([[special, "render-box"]]);
      const result = await invalid.conn.submit(
        {
          ...chainArtifact(),
          schemaHash: buildDinksterRegistry(C0, placementNodesPayload).hash,
        },
        { placement },
      );
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.diagnostics[0]?.code).toBe("submit.placementInvalid");
    }
    expect(
      invalid.requests.some((request) => request.init?.method === "POST"),
    ).toBe(false);
  });

  it.each(["job-fixed", "other-job"].flatMap(jobId => [undefined, 502, 504].map(status => ({ jobId, status }))))(
    "checks a lost local acknowledgement against the original job: $jobId, $status", async ({ jobId, status }) => {
    const { conn, requests } = submitHarness(url => {
      if (url.endsWith("/api/jobs") && status) return jsonResponse(status, {});
      if (url.endsWith("/api/jobs")) throw new TypeError("connection lost");
      if (url.endsWith("/api/jobs/cid/job-fixed"))
        return jsonResponse(200, { clientId: "cid", jobId, state: "queued", jobRef: "original" });
      return nodesRoute(url);
    });
    await conn.fetchSchemas();
    const submitted = conn.submit(chainArtifact());
    if (jobId === "job-fixed") await expect(submitted).resolves.toMatchObject({ ok: true, jobRef: "original" });
    else await expect(submitted).rejects.toMatchObject({ method: "POST", status });
    expect(requests.filter(request => request.init?.method === "POST")).toHaveLength(1);
  });

  it("recovers a lost guarded acknowledgement by reading the same job without replaying it", async () => {
    const { conn, requests } = submitHarness((url) => {
      if (url.endsWith("/api/project-runs")) throw new TypeError("connection lost");
      if (url.endsWith("/api/jobs/cid/job-fixed"))
        return jsonResponse(200, { clientId: "cid", jobId: "job-fixed", state: "completed", jobRef: "original" });
      return nodesRoute(url);
    }, "source");
    await conn.fetchSchemas();
    const destination = { homeId: "studio", selection: "5", principalId: "person", ownerId: "person", environmentId: "engine", snapshot: "2" };
    const result = await conn.submit(chainArtifact(), {
      expectedEnvironmentId: "engine", remoteProject: { id: "film", uid: "original-film", destination },
    });
    expect(result).toMatchObject({ ok: true, jobRef: "original" });
    const posts = requests.filter(request => request.init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]!.init!.body as string)).toMatchObject({
      project: "film", expectedProjectUid: "original-film", expectedEnvironmentId: "engine", destination,
    });
  });

  it("keeps placement and the selected environment unchanged on asset consent retries", async () => {
    let posts = 0;
    const { conn, requests } = submitHarness(
      (url, init) =>
        placementNodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? ++posts === 1
            ? jsonResponse(409, {
                error: "assets-missing",
                assets: [
                  {
                    digest: `blake3:${"a".repeat(64)}`,
                    name: "model",
                    status: "missing",
                    sources: ["https://assets.test/model"],
                    fetchable: true,
                  },
                ],
              })
            : jsonResponse(202, {
                clientId: "cid",
                jobId: "job-fixed",
                state: "queued",
              })
          : undefined),
    );
    await conn.fetchSchemas();
    const placement = { n1: "render-box" };
    const options = { placement, expectedEnvironmentId: "selected-environment" };
    const first = await conn.submit(
      {
        ...chainArtifact(),
        schemaHash: buildDinksterRegistry(C0, placementNodesPayload).hash,
      },
      options,
    );
    expect(first.ok).toBe(false);
    if (first.ok || !("retryWithAssets" in first))
      throw new Error("expected an assets-missing retry");

    placement.n1 = "changed-after-submit";
    options.expectedEnvironmentId = "another-environment";
    expect((await first.retryWithAssets([`blake3:${"a".repeat(64)}`])).ok).toBe(
      true,
    );
    const bodies = requests
      .filter((request) => request.init?.method === "POST")
      .map(
        (request) =>
          JSON.parse(request.init!.body as string) as Record<string, unknown>,
      );
    expect(bodies.map((body) => body["placement"])).toEqual([
      { n1: "render-box" },
      { n1: "render-box" },
    ]);
    expect(bodies.map((body) => body["expectedEnvironmentId"])).toEqual([
      "selected-environment", "selected-environment",
    ]);
  });

  it("requires reselection after an environment mismatch without retrying", async () => {
    const { conn, requests } = submitHarness((url, init) =>
      nodesRoute(url) ?? (url.endsWith("/api/jobs") && init?.method === "POST"
        ? jsonResponse(409, { error: "environment-changed" }) : undefined));
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact(), { expectedEnvironmentId: "selected-environment" });
    expect(result).toMatchObject({ ok: false, diagnostics: [{ code: "submit.environmentChanged" }] });
    expect(result).not.toHaveProperty("retryWithAssets");
    expect(requests.filter((request) => request.init?.method === "POST")).toHaveLength(1);
  });

  it("reports a license refusal without review data or a retry", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(409, {
              error: "model-license-required",
              models: [
                {
                  name: "Example model",
                  action: "refuse",
                  category: "non-commercial",
                  source: null,
                  permitted: false,
                  token: "a".repeat(64),
                  evidence: "https://huggingface.co/private/model",
                },
                {
                  name: "Other model",
                  action: "refuse",
                  category: "unknown",
                  source: null,
                  permitted: false,
                  token: "b".repeat(64),
                  evidence: "",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    expect(result).toEqual({
      ok: false,
      diagnostics: [
        {
          severity: "error",
          origin: "validation",
          code: "submit.modelLicenseRequired",
          message:
            "Example model cannot be used. Its license is Non-commercial only, which is set to Refuse in Model license rules.",
        },
        {
          severity: "error",
          origin: "validation",
          code: "submit.modelLicenseRequired",
          message:
            "Other model cannot be used. Its license is Unknown, which is set to Refuse in Model license rules.",
        },
      ],
    });
  });

  it.each([undefined, true, false])(
    "POSTs the converted graph and snapshot storage choice %s",
    async (imageStorageFloat16) => {
      const { conn, requests } = submitHarness(
        (url, init) =>
          nodesRoute(url) ??
          (url.endsWith("/api/jobs") && init?.method === "POST"
            ? jsonResponse(202, {
                clientId: "cid",
                jobId: "job-fixed",
                state: "queued",
              })
            : undefined),
      );
      await conn.fetchSchemas();
      const artifact = chainArtifact();
      const result = await conn.submit({
        ...artifact,
        snapshot: {
          ...artifact.snapshot,
          ...(imageStorageFloat16 === undefined ? {} : { imageStorageFloat16 }),
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(result.execution).toEqual(ref("job-fixed"));
      const post = requests.find((r) => r.init?.method === "POST")!;
      const body = JSON.parse(post.init!.body as string) as Record<
        string,
        unknown
      >;
      expect(body["imageStorageFloat16"]).toBe(imageStorageFloat16 === true);
      expect(body["clientId"]).toBe("cid");
      expect(body["jobId"]).toBe("job-fixed");
      expect(body["targets"]).toEqual(["n1"]);
      expect(body["graph"]).toEqual({
        nodes: {
          n0: { nodeType: "std.math.add_ints", inputs: { a: 3, b: 4 } },
          n1: {
            nodeType: "std.math.add_ints",
            inputs: { a: { $link: { node: "n0", output: "sum" } }, b: 10 },
          },
        },
      });
    },
  );

  it("rejects an artifact compiled for another connection", async () => {
    const { conn } = submitHarness(nodesRoute);
    await conn.fetchSchemas();
    const foreign = { ...chainArtifact(), connection: asConnectionId("other") };
    const result = await conn.submit(foreign);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics[0]!.code).toBe("submit.wrongConnection");
  });

  it("rejects before schemas are fetched and on schema-hash drift", async () => {
    const { conn } = submitHarness(nodesRoute);
    const unfetched = await conn.submit(chainArtifact());
    expect(unfetched.ok).toBe(false);
    if (unfetched.ok) throw new Error("unreachable");
    expect(unfetched.diagnostics[0]!.code).toBe("submit.staleSchemas");

    await conn.fetchSchemas();
    const stale = { ...chainArtifact(), schemaHash: "someone-else" };
    const drifted = await conn.submit(stale);
    expect(drifted.ok).toBe(false);
    if (drifted.ok) throw new Error("unreachable");
    expect(drifted.diagnostics[0]!.code).toBe("submit.staleSchemas");
  });

  it("rejects full-scope submission when the graph has no output nodes", async () => {
    const { conn } = submitHarness(nodesRoute);
    await conn.fetchSchemas();
    const artifact = chainArtifact();
    const full = {
      ...artifact,
      scope: { kind: "full" } as const,
    };
    delete (full as { partialTargets?: unknown }).partialTargets;
    const result = await conn.submit(full);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics[0]!.code).toBe("submit.noTargets");
  });

  it("maps structured rejection diagnostics with provenance anchoring", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(400, {
              diagnostics: [
                {
                  severity: "error",
                  code: "missing-input",
                  nodeId: "n1",
                  inputId: "items.item0.image",
                  message: "input 'a' is not connected",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const artifact = chainArtifact();
    const result = await conn.submit({
      ...artifact,
      provenance: {
        ...artifact.provenance,
        inputSources: {
          ...artifact.provenance.inputSources,
          n1: {
            ...artifact.provenance.inputSources?.["n1"],
            "items.item0.image": {
              node: asNodeId("n1"),
              port: asPortId("items.item0.image"),
            },
          },
        },
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics).toHaveLength(1);
    const d = result.diagnostics[0]!;
    expect(d.code).toBe("validation.missing-input");
    expect(d.message).toBe("input 'a' is not connected");
    expect(d.anchor?.occurrence).toEqual({ instancePath: [], node: "n1" });
    expect(d.anchor?.port).toEqual({ node: "n1", port: "items.item0.image" });
    expect(d.data).toEqual({ runtimeId: "n1", inputId: "items.item0.image" });
  });

  it("falls back from a body refusal to its owning region and input", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        regionNodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(400, {
              diagnostics: [
                {
                  severity: "error",
                  code: "region-binding-length-mismatch",
                  nodeId: "r/body",
                  inputId: "item",
                  message: "region inputs have different lengths",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const artifact = chainArtifact();
    const result = await conn.submit({
      ...artifact,
      schemaHash: buildDinksterRegistry(C0, regionNodesPayload).hash,
      dinksterGraph: {
        nodes: {
          r: {
            region: {
              kind: "repeat",
              ports: { item: { kind: "concrete", types: ["INT"] } },
              elementPorts: ["item"],
              inputs: { item: [1] },
              body: { nodes: { body: { nodeType: "Body", inputs: {} } } },
              outputs: {},
            },
          },
        },
      } as never,
      dinksterTargets: ["r"],
      provenance: {
        ...artifact.provenance,
        toSource: { ...artifact.provenance.toSource, r: "region-occurrence" },
        inputSources: {
          ...artifact.provenance.inputSources,
          r: {
            item: {
              node: asNodeId("region-occurrence"),
              port: asPortId("items"),
            },
          },
        },
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics[0]).toMatchObject({
      code: "validation.region-binding-length-mismatch",
      anchor: { occurrence: { instancePath: [], node: "region-occurrence" } },
      data: { runtimeId: "r/body", inputId: "item" },
    });
    expect(result.diagnostics[0]!.anchor?.port).toEqual({
      node: "region-occurrence",
      port: "items",
    });
  });

  it("anchors a nested body refusal to its exact occurrence and abstains for ordinary paths", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        regionNodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(400, {
              diagnostics: [
                {
                  severity: "error",
                  code: "inner-refusal",
                  nodeId: "outer/inner/body",
                  inputId: "value",
                  message: "inner failed",
                },
                {
                  severity: "error",
                  code: "foreign-refusal",
                  nodeId: "ordinary/foreign",
                  message: "foreign failed",
                },
                {
                  severity: "error",
                  code: "malformed-refusal",
                  nodeId: "outer//body",
                  message: "malformed path",
                },
                {
                  severity: "error",
                  code: "unknown-refusal",
                  nodeId: "outer/unknown",
                  message: "unknown path",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const artifact = chainArtifact();
    const result = await conn.submit({
      ...artifact,
      schemaHash: buildDinksterRegistry(C0, regionNodesPayload).hash,
      dinksterGraph: {
        nodes: {
          outer: {
            region: {
              kind: "repeat",
              ports: { item: { kind: "concrete", types: ["INT"] } },
              elementPorts: ["item"],
              inputs: { item: [1] },
              body: {
                nodes: {
                  inner: {
                    region: {
                      kind: "repeat",
                      ports: { item: { kind: "concrete", types: ["INT"] } },
                      elementPorts: ["item"],
                      inputs: { item: [1] },
                      body: {
                        nodes: { body: { nodeType: "Body", inputs: {} } },
                      },
                      outputs: {},
                    },
                  },
                },
              },
              outputs: {},
            },
          },
          ordinary: { nodeType: "Ordinary", inputs: {} },
        },
      } as never,
      dinksterTargets: ["outer"],
      provenance: {
        ...artifact.provenance,
        toSource: {
          ...artifact.provenance.toSource,
          outer: "outer-occurrence",
          "outer.inner": "outer-occurrence.inner-occurrence",
          "outer.inner.body":
            "outer-occurrence.inner-occurrence.body-occurrence",
          "ordinary.foreign": "unrelated-occurrence",
          "outer..body": "malformed-occurrence",
          "outer.unknown": "unknown-occurrence",
        },
        inputSources: {
          ...artifact.provenance.inputSources,
          "outer.inner.body": {
            value: {
              node: asNodeId("body-occurrence"),
              port: asPortId("value"),
            },
          },
        },
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics[0]).toMatchObject({
      code: "validation.inner-refusal",
      message: "inner failed",
      anchor: {
        occurrence: {
          instancePath: ["outer-occurrence", "inner-occurrence"],
          node: "body-occurrence",
        },
        port: { node: "body-occurrence", port: "value" },
      },
      data: { runtimeId: "outer/inner/body", inputId: "value" },
    });
    expect(result.diagnostics[1]).toMatchObject({
      code: "validation.foreign-refusal",
    });
    expect(result.diagnostics[1]!.anchor).toBeUndefined();
    expect(result.diagnostics[2]).toMatchObject({
      code: "validation.malformed-refusal",
    });
    expect(result.diagnostics[2]!.anchor).toBeUndefined();
    expect(result.diagnostics[3]).toMatchObject({
      code: "validation.unknown-refusal",
    });
    expect(result.diagnostics[3]!.anchor).toBeUndefined();
  });

  it("anchors unavailable vision capability details to the responsible node", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(400, {
              error: "capability-unavailable",
              diagnostics: [
                {
                  severity: "error",
                  code: "capability-unavailable",
                  message:
                    "Preprocess Realistic Line Art cannot run because a compatible vision-processing implementation is unavailable on this server. Install or reconnect the standard vision components, then retry.",
                  nodeId: "n1",
                  nodeType: "dinkster.preprocess.lineart_realistic",
                  title: "Preprocess Realistic Line Art",
                  capability: "a compatible vision-processing implementation",
                  remedy:
                    "Install or reconnect the standard vision components, then retry.",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics[0]).toMatchObject({
      code: "validation.capability-unavailable",
      message: expect.stringContaining("Preprocess Realistic Line Art"),
      anchor: { occurrence: { instancePath: [], node: "n1" } },
      data: {
        runtimeId: "n1",
        nodeType: "dinkster.preprocess.lineart_realistic",
        title: "Preprocess Realistic Line Art",
        capability: "a compatible vision-processing implementation",
        remedy:
          "Install or reconnect the standard vision components, then retry.",
      },
    });
  });

  it("prefers an actionable message over a legacy rejection code", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(400, {
              error: "vision-provider-unavailable",
              message:
                "Preprocess Realistic Line Art needs a compatible vision component.",
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics[0]).toMatchObject({
      code: "execution.submit.vision-provider-unavailable",
      message:
        "Preprocess Realistic Line Art needs a compatible vision component.",
      data: {
        status: 400,
        code: "vision-provider-unavailable",
        operation: "submit",
      },
    });
  });

  it("preserves submission authorization status, code, message, capability, and scope", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(403, {
              error: "capability-required",
              message: "scope shared requires jobs:submit",
              capability: "jobs:submit",
              scope: "shared",
            })
          : undefined),
    );
    await conn.fetchSchemas();

    const result = await conn.submit(chainArtifact());
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "execution.submit.capability-required",
          message: "scope shared requires jobs:submit",
          data: {
            status: 403,
            code: "capability-required",
            operation: "submit",
            capability: "jobs:submit",
            scope: "shared",
          },
        },
      ],
    });
  });

  it("decodes assets-missing preflight rejections into a legible typed diagnostic", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(409, {
              error: "assets-missing",
              assets: [
                {
                  digest: `blake3:${"a".repeat(64)}`,
                  name: "portrait.png",
                  status: "missing",
                  sources: ["https://one", "https://two"],
                  fetchable: true,
                  kind: "image/reference",
                  size: 2048,
                  unknownFutureField: true,
                },
                {
                  digest: `blake3:${"b".repeat(64)}`,
                  name: "broken.vae",
                  status: "failed",
                  sources: [],
                  fetchable: true,
                  destination: "/home/user/Dinkster/Models/vae",
                  detail: "checksum mismatch",
                  packagedFrom: ["models.base"],
                },
                {
                  digest: `blake3:${"c".repeat(64)}`,
                  name: "disabled.safetensors",
                  status: "missing",
                  sources: [],
                  fetchable: false,
                  disabledLocations: ["studio"],
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    const diagnostic = result.diagnostics[0]!;
    expect(diagnostic.code).toBe("submit.assetsMissing");
    expect(diagnostic.message).toContain(
      "portrait.png (aaaaaaaaaaaa, missing, image/reference)",
    );
    expect(diagnostic.message).toContain("2 known download sources");
    expect(diagnostic.message).toContain("broken.vae (bbbbbbbbbbbb, failed)");
    expect(diagnostic.message).toContain("ships with pack models.base");
    expect(diagnostic.message).not.toContain("not yet implemented");
    expect(diagnostic.data?.["assets"] as unknown[]).toHaveLength(3);
    expect(
      (diagnostic.data?.["assets"] as { disabledLocations?: string[] }[])[2]
        ?.disabledLocations,
    ).toEqual(["studio"]);
    expect(
      (
        diagnostic.data?.["assets"] as {
          kind?: string;
          size?: number;
          packagedFrom?: string[];
        }[]
      )[0],
    ).toMatchObject({ kind: "image/reference", size: 2048 });
    expect(
      (
        diagnostic.data?.["assets"] as {
          packagedFrom?: string[];
          destination?: string;
        }[]
      )[1],
    ).toMatchObject({
      packagedFrom: ["models.base"],
      destination: "/home/user/Dinkster/Models/vae",
    });
  });

  it("retains name-only model requirements separately from digests with their original diagnostic anchor", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(409, {
              error: "assets-missing",
              assets: [
                {
                  name: "wan_2.1_vae.safetensors",
                  kind: "model/vae",
                  status: "missing",
                  verification: "unverified",
                  sources: [],
                  fetchable: false,
                  nodeId: "n0",
                  inputId: "a",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      severity: "error",
      code: "validation.asset.nameUnavailable",
      anchor: { occurrence: { instancePath: [], node: "n0" } },
      data: { runtimeId: "n0", inputId: "a" },
    });
    expect(result.diagnostics[0]!.message).toContain("wan_2.1_vae.safetensors");
    expect(result.diagnostics[0]!.message).toContain("model/vae");
    expect(result.diagnostics[0]!.message).toContain("mounted folder");
    expect(result).toHaveProperty("retryWithAssets");
    expect(result).toHaveProperty("assetsMissing", {
      error: "assets-missing",
      assets: [],
      models: [{ name: "wan_2.1_vae.safetensors", kind: "model/vae" }],
    });
  });

  it.each(["selector-lowering", "node-unavailable", "resident-process-boundary"])("keeps every %s refusal anchored to its source", async (error) => {
    const { conn } = submitHarness((url, init) => nodesRoute(url) ??
      (url.endsWith("/api/jobs") && init?.method === "POST" ? jsonResponse(400, {
        error, message: "First reason",
        problems: [
          { code: error, message: "First reason", nodeId: "n0" },
          { code: error, message: "Second reason", nodeId: "n1", inputId: "a" },
        ],
      }) : undefined));
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    if (result.ok) throw new Error("unexpected acceptance");
    expect(result.diagnostics).toMatchObject([
      { code: `validation.${error}`, message: "First reason", anchor: { occurrence: { node: "n0" } } },
      { message: "Second reason", anchor: { occurrence: { node: "n1" }, port: { node: "n1", port: "a" } } },
    ]);
  });

  it("anchors each secret refusal to its node and input with the machine it names", async () => {
    const { conn } = submitHarness(
      (url, init) =>
        nodesRoute(url) ??
        (url.endsWith("/api/jobs") && init?.method === "POST"
          ? jsonResponse(409, {
              error: "secrets-not-ready",
              problems: [
                {
                  code: "machine-not-trusted",
                  message:
                    'RipperPC is not trusted to use the secret "image-host".',
                  machine: "RipperPC",
                  action: "Trust this machine",
                  nodeId: "n1",
                  inputId: "a",
                },
                {
                  code: "machine-not-trusted",
                  message:
                    'Studio is not trusted to use the secret "image-host".',
                  machine: "Studio",
                  nodeId: "n0",
                  inputId: "a",
                },
              ],
            })
          : undefined),
    );
    await conn.fetchSchemas();
    const result = await conn.submit(chainArtifact());
    if (result.ok) throw new Error("unreachable");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "validation.machine-not-trusted",
        message: 'RipperPC is not trusted to use the secret "image-host".',
        anchor: {
          occurrence: { instancePath: [], node: "n1" },
          port: { node: "n1", port: "a" },
        },
        data: {
          runtimeId: "n1",
          inputId: "a",
          machine: "RipperPC",
          action: "Trust this machine",
        },
      }),
      expect.objectContaining({
        code: "validation.machine-not-trusted",
        anchor: {
          occurrence: { instancePath: [], node: "n0" },
          port: { node: "n0", port: "a" },
        },
        data: { runtimeId: "n0", inputId: "a", machine: "Studio" },
      }),
    ]);
  });
});

// ---------------------------------------------------------------------------
// Job hydration + replay
// ---------------------------------------------------------------------------

describe("job hydration and replay", () => {
  const videoArtifact = {
    nodeId: "save-video",
    digest: `blake3:${"d".repeat(64)}`,
    name: "render.webm",
    size: 4043,
    mediaType: "video/webm",
    virtualPath: "output/render.webm",
  };
  const completedJob = {
    clientId: "cid",
    jobId: "j1",
    state: "completed",
    nodeStates: { n0: "completed", n1: "completed" },
    executed: ["n0", "n1"],
    cached: [],
    skipped: [],
    outputs: { n1: { sum: { typeId: "INT", fingerprint: "abc", meta: {} } } },
  };

  function replayHarness(routes: Record<string, unknown>) {
    const fetchFn: FetchLike = async (url) => {
      for (const [suffix, payload] of Object.entries(routes)) {
        if (url.endsWith(suffix)) return jsonResponse(200, payload);
      }
      if (url.includes("/api/jobs/"))
        return jsonResponse(404, { error: "no such job" });
      throw new Error(`unexpected fetch: ${url}`);
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn,
    });
    const store = new ExecutionStore();
    conn.onEvent((e) => store.apply(e));
    const seedRunning = (jobId: string): void => {
      store.apply({ kind: "started", execution: ref(jobId), timestamp: 0 });
    };
    return { conn, store, seedRunning };
  }

  it("fetches one job record keyed by clientId + jobId", async () => {
    const sourceDocument = `blake3:${"e".repeat(64)}`;
    const { conn } = replayHarness({
      "/api/jobs/cid/j1": {
        ...completedJob,
        artifacts: [videoArtifact],
        sourceDocument,
      },
    });
    const job = await conn.fetchJob("j1");
    expect(job?.state).toBe("completed");
    expect(job?.artifacts).toEqual([videoArtifact]);
    expect(job?.sourceDocument).toBe(sourceDocument);
    expect(await conn.fetchJob("missing")).toBeUndefined();
  });

  it("retains saved-file previews and descriptor-only sizes without a per-job file cap", async () => {
    const preview = {
      digest: `blake3:${"a".repeat(64)}`,
      name: "preview.webp",
      size: 238,
      mediaType: "image/webp",
      virtualPath: `previews/${"a".repeat(64)}/preview.webp`,
    };
    const artifacts = Array.from({ length: 4097 }, (_, index) => ({
      ...videoArtifact,
      nodeId: index < 4096 ? "save-image" : "another-save",
      name: `render-${index}.exr`,
      size: 1024 * 1024 * 1024 + index + 1,
      mediaType: "image/x-exr",
      virtualPath: `mounts/output/render-${index}.exr`,
      ...(index === 4096 ? { preview } : {}),
    }));
    const { conn } = replayHarness({
      "/api/jobs/cid/j1": { ...completedJob, artifacts },
    });
    const job = await conn.fetchJob("j1");
    expect(job?.artifacts).toEqual(artifacts);
  });

  it("replays a completed job into node states and a terminal transition", async () => {
    const { conn, store, seedRunning } = replayHarness({});
    seedRunning("j1");
    conn.replayJob("j1", completedJob);
    const state = store.get(ref("j1"))!;
    expect(state.status).toBe("completed");
    expect(state.nodes["n0"]).toEqual({ state: "done" });
    // The target's result descriptor hydrates into a per-output summary.
    expect(state.nodes["n1"]).toEqual({
      state: "done",
      outputs: { sum: { typeId: "INT" } },
    });
  });

  it("fetches and replays a failed job with the culprit node and error hints", async () => {
    const failedJob = {
      clientId: "cid",
      jobId: "j2",
      state: "failed",
      nodeStates: { n0: "completed" },
      error: {
        kind: "execution",
        nodeId: "n1",
        message: "boom",
        traceback: "tb1\ntb2",
        hints: [
          {
            code: "dtype-mismatch",
            message: "Input dtype Float does not match required dtype Half.",
          },
        ],
      },
    };
    const { conn, store, seedRunning } = replayHarness({
      "/api/jobs/cid/j2": failedJob,
    });
    seedRunning("j2");
    const fetched = await conn.fetchJob("j2");
    expect(fetched).toBeDefined();
    conn.replayJob("j2", fetched!);
    const state = store.get(ref("j2"))!;
    expect(state.status).toBe("error");
    expect(state.nodes["n1"]).toEqual({ state: "error" });
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0]!.message).toBe("boom");
    expect(state.errors[0]!.runtime?.hints).toEqual([
      {
        code: "dtype-mismatch",
        message: "Input dtype Float does not match required dtype Half.",
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Native reconciliation
// ---------------------------------------------------------------------------

describe("reconcileDinksterExecutions", () => {
  function harness(routes: Record<string, unknown>) {
    const requested: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      requested.push(url);
      for (const [suffix, payload] of Object.entries(routes)) {
        if (url.endsWith(suffix)) return jsonResponse(200, payload);
      }
      if (url.includes("/api/jobs/"))
        return jsonResponse(404, { error: "no such job" });
      throw new Error(`unexpected fetch: ${url}`);
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn,
    });
    const store = new ExecutionStore();
    conn.onEvent((e) => store.apply(e));
    const seedRunning = (jobId: string): void => {
      store.apply({ kind: "started", execution: ref(jobId), timestamp: 0 });
    };
    return { conn, store, requested, seedRunning };
  }

  it.each(["accepted", "refused", "failed"] as const)(
    "admits a fetched reconnect record before replaying outputs or completion: %s",
    async (scenario) => {
      const outputs = { n1: { sum: { typeId: "INT", value: 29 } } };
      const { conn, store, seedRunning } = harness({
        "/api/jobs/cid/j1": {
          state: "completed",
          nodeStates: { n1: "completed" },
          outputs,
          artifacts: [],
        },
      });
      seedRunning("j1");
      let acknowledge!: () => void;
      let requested!: () => void;
      const request = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const pass = reconcileDinksterExecutions(conn, store, () => async () => {
        requested();
        await new Promise<void>((resolve, reject) => {
          acknowledge = () =>
            scenario === "failed"
              ? reject(new Error("result read unavailable"))
              : resolve();
        });
        return scenario === "accepted";
      });
      await request;
      expect(store.get(ref("j1"))).toMatchObject({
        status: "running",
        nodes: {},
        outputs: {},
        artifactsHydrated: false,
      });
      acknowledge();
      await pass;
      expect(store.get(ref("j1"))).toMatchObject(
        scenario === "accepted"
          ? {
              status: "completed",
              nodes: { n1: { state: "done", outputs: { sum: { value: 29 } } } },
              outputs,
              artifactsHydrated: true,
            }
          : {
              status: "running",
              nodes: {},
              outputs: {},
              artifactsHydrated: false,
            },
      );
      if (scenario !== "accepted") {
        await reconcileDinksterExecutions(conn, store, () => async () => true);
        expect(store.get(ref("j1"))).toMatchObject({
          status: "completed",
          outputs,
          artifactsHydrated: true,
        });
      }
    },
  );

  it.each(["completed", "failed", "cancelled"] as const)(
    "hydrates saved files after a live terminal event: %s",
    async (state) => {
      const job: Record<string, unknown> = { state: "running" };
      const { conn, store, seedRunning } = harness({ "/api/jobs/cid/j1": job });
      let hydration: Promise<void> | undefined;
      conn.onLiveTerminal((execution) => {
        hydration = hydrateDinksterTerminalExecution(conn, store, execution);
      });
      seedRunning("j1");
      conn.ingest({ type: "run_finished", jobId: "j1" });
      expect(store.get(ref("j1"))!.status).toBe("running");
      expect(await conn.fetchJobOutputs("j1")).toEqual({});

      const outputs = {
        save: {
          images: {
            typeId: "IMAGE",
            fingerprint: "saved-image",
            meta: { shape: [2, 48, 64, 3] },
          },
        },
      };
      const artifacts = [
        {
          nodeId: "save",
          digest: `blake3:${"7".repeat(64)}`,
          name: "saved.mp4",
          size: 137,
          mediaType: "video/mp4",
          virtualPath: "mounts/renders/saved.mp4",
        },
      ];
      Object.assign(job, {
        state,
        ...(state === "completed" ? { outputs } : {}),
        artifacts,
        automaticValues: [
          { nodeId: "save", inputId: "fps", value: 24, source: "default" },
        ],
      });
      conn.ingest({ type: "job_state", jobId: "j1", state });
      expect(hydration).toBeDefined();
      const results = vi.fn();
      const unsubscribe = store.executions.subscribe(results);
      await hydration;
      unsubscribe();
      expect(results).toHaveBeenCalledTimes(1);
      expect(store.get(ref("j1"))!.status).toBe(
        state === "failed" ? "error" : state,
      );
      expect(store.get(ref("j1"))!.outputs).toEqual(
        state === "completed" ? outputs : {},
      );
      expect(store.get(ref("j1"))!.artifacts).toEqual(artifacts);
      expect(store.get(ref("j1"))!.artifactsHydrated).toBe(true);
      expect(store.get(ref("j1"))!.automaticValues).toEqual([
        { runtimeNodeId: "save", inputId: "fps", value: 24, workedOut: false },
      ]);

      const cached = harness({ "/api/jobs/cid/j1": job });
      cached.seedRunning("j1");
      cached.conn.ingest({ type: "job_state", jobId: "j1", state });
      await reconcileDinksterExecutions(cached.conn, cached.store);
      expect(cached.store.get(ref("j1"))).toMatchObject({
        status: state === "failed" ? "error" : state,
        artifacts,
        artifactsHydrated: true,
      });
    },
  );

  it("completes a run whose terminal event was missed, hydrating output descriptors", async () => {
    const outputs = {
      n1: { sum: { typeId: "INT", fingerprint: "abc", meta: {}, length: 4 } },
    };
    const artifacts = [
      {
        nodeId: "n1",
        digest: `blake3:${"e".repeat(64)}`,
        name: "result.mp4",
        size: 1234,
        mediaType: "video/mp4",
        virtualPath: "output/result.mp4",
      },
    ];
    const { conn, store, seedRunning } = harness({
      "/api/jobs/cid/j1": {
        state: "completed",
        nodeStates: { n0: "completed", n1: "completed" },
        outputs,
        artifacts,
        submittedBy: { principalId: "queue-agent", kind: "agent" },
        automaticValues: [
          {
            nodeId: "n1",
            inputId: "b",
            value: 24,
            source: "default",
            reason: "lookup-timeout",
          },
          { nodeId: "n1", inputId: "a", value: 3, source: "worked-out" },
        ],
      },
    });
    seedRunning("j1");
    await reconcileDinksterExecutions(conn, store);
    const state = store.get(ref("j1"))!;
    expect(state.status).toBe("completed");
    expect(state.outputs["n1"]).toEqual(outputs.n1);
    expect(state.artifacts).toEqual(artifacts);
    expect(state.artifactsHydrated).toBe(true);
    expect(state.submittedBy).toEqual({
      principalId: "queue-agent",
      kind: "agent",
    });
    expect(state.automaticValues).toEqual([
      { runtimeNodeId: "n1", inputId: "b", value: 24, workedOut: false },
      { runtimeNodeId: "n1", inputId: "a", value: 3, workedOut: true },
    ]);
  });

  it("hydrates a completed run when reconnect lands after run_finished but before job_state", async () => {
    const artifacts = [
      {
        nodeId: "save",
        digest: `blake3:${"7".repeat(64)}`,
        name: "result.webm",
        size: 4043,
        mediaType: "video/webm",
        virtualPath: "output/result.webm",
      },
    ];
    const { conn, store, seedRunning } = harness({
      "/api/jobs/cid/gap": { state: "completed", artifacts },
    });
    seedRunning("gap");
    conn.ingest({ type: "run_finished", jobId: "gap" });
    expect(store.get(ref("gap"))).toMatchObject({
      status: "running",
      artifactsHydrated: false,
    });

    await reconcileDinksterExecutions(conn, store);

    expect(store.get(ref("gap"))).toMatchObject({
      status: "completed",
      artifacts,
      artifactsHydrated: true,
    });
  });

  it("replays a missed skip cascade as normal skipped states", async () => {
    const { conn, store, seedRunning } = harness({
      "/api/jobs/cid/j2": {
        state: "completed",
        nodeStates: { m: "completed", a: "skipped", b: "skipped" },
      },
    });
    seedRunning("j2");
    await reconcileDinksterExecutions(conn, store);
    const state = store.get(ref("j2"))!;
    expect(state.status).toBe("completed");
    expect(state.nodes["a"]).toEqual({ state: "skipped" });
    expect(state.nodes["b"]).toEqual({ state: "skipped" });
    expect(state.errors).toEqual([]);
  });

  it("FR-6 hydrates a still-running job snapshot: nodes finished during the gap are not lost", async () => {
    // node_finished is incremental and never re-announced; only the fetched
    // record can fill the gap for a run that is STILL live after reconnect.
    const { conn, store, seedRunning } = harness({
      "/api/jobs/cid/j6": {
        state: "running",
        nodeStates: { n0: "completed", n1: "running" },
      },
    });
    seedRunning("j6");
    await reconcileDinksterExecutions(conn, store);
    const state = store.get(ref("j6"))!;
    expect(state.status).toBe("running");
    expect(state.nodes["n0"]).toEqual({ state: "done" });
    expect(state.nodes["n1"]).toEqual({ state: "running" });
  });

  it("FR-6 a delayed running snapshot never regresses a node that finished live during the fetch", async () => {
    // The race: reconcile fetches the job (capturing n0 as running), a live
    // terminal node state for n0 arrives while the fetch is pending, then the
    // stale fetch resolves. The snapshot must not overwrite the newer live
    // terminal state - while still gap-filling nodes the store never saw.
    let gate: (() => void) | undefined;
    const fetchFn: FetchLike = async () => {
      await new Promise<void>((resolve) => {
        gate = resolve;
      });
      return jsonResponse(200, {
        clientId: "cid",
        jobId: "j8",
        state: "running",
        nodeStates: { n0: "running", n1: "completed" },
      });
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn,
    });
    const store = new ExecutionStore();
    conn.onEvent((e) => store.apply(e));
    store.apply({ kind: "started", execution: ref("j8"), timestamp: 0 });
    const pass = reconcileDinksterExecutions(conn, store);
    while (gate === undefined) await Promise.resolve();
    // Live wire races past the pending fetch: n0 finishes.
    store.apply({
      kind: "nodeStates",
      execution: ref("j8"),
      timestamp: 1,
      nodes: { n0: { state: "done" } },
    });
    gate();
    await pass;
    const state = store.get(ref("j8"))!;
    expect(state.status).toBe("running");
    expect(state.nodes["n0"]).toEqual({ state: "done" }); // newer live terminal survives
    expect(state.nodes["n1"]).toEqual({ state: "done" }); // gap-filled from the snapshot
  });

  it("CL2 a reconnect during an in-flight native pass supersedes its loss verdict", async () => {
    let gate: (() => void) | undefined;
    let fetches = 0;
    const fetchFn: FetchLike = async () => {
      fetches += 1;
      if (fetches === 1) {
        // Block the first pass's job read until the second reconnect lands.
        await new Promise<void>((resolve) => {
          gate = resolve;
        });
        return jsonResponse(404, { error: "no such job" }); // obsolete answer
      }
      return jsonResponse(200, {
        clientId: "cid",
        jobId: "j9",
        state: "running",
      });
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn,
    });
    const store = new ExecutionStore();
    conn.onEvent((e) => store.apply(e));
    store.apply({ kind: "started", execution: ref("j9"), timestamp: 0 });
    const first = reconcileDinksterExecutions(conn, store);
    while (gate === undefined) await Promise.resolve();
    const second = reconcileDinksterExecutions(conn, store); // bumps the generation
    gate();
    await Promise.all([first, second]);
    // The stale 404 must not mark a live job lost; the rerun saw it running.
    expect(store.get(ref("j9"))!.status).toBe("running");
    expect(fetches).toBe(2);
  });

  it("marks an execution lost when the server disowns its job", async () => {
    const { conn, store, seedRunning } = harness({});
    seedRunning("j4");
    await reconcileDinksterExecutions(conn, store);
    const state = store.get(ref("j4"))!;
    expect(state.status).toBe("interrupted");
    expect(state.errors[0]!.code).toBe("execution.lost");
  });
});

// ---------------------------------------------------------------------------
// Execution log backfill from the run journal
// ---------------------------------------------------------------------------

describe("execution log backfill", () => {
  const logWire = (
    jobId: string,
    runId: string,
    seq: number,
    level: "info" | "warning",
    message: string,
    code?: string,
  ): Readonly<Record<string, unknown>> & { type: string } => ({
    type: "node_event",
    event: "log",
    jobId,
    runId,
    nodeId: "n1",
    seq,
    clientId: "cid",
    data: {
      level,
      message,
      ts: 1000 + seq,
      ...(code === undefined ? {} : { code }),
    },
  });
  const journalRecord = (
    seq: number,
    name: string,
    payload: unknown,
  ): Record<string, unknown> => ({
    seq,
    name,
    payload,
    durable: true,
    timestamp: 50 + seq,
  });
  const journalUrl = (runId: string, after: number): string =>
    `http://test/api/runs/${runId}/journal?scope=local&after=${after}&limit=1000`;

  function harness(routes: Record<string, unknown>) {
    const requested: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      requested.push(url);
      const payload = routes[url];
      if (payload !== undefined) return jsonResponse(200, payload);
      if (url.includes("/journal"))
        return jsonResponse(404, { error: "no journal for run" });
      throw new Error(`unexpected fetch: ${url}`);
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn,
    });
    const store = new ExecutionStore();
    conn.onEvent((e) => store.apply(e));
    return { conn, store, requested };
  }

  it("replays only journal log records into the store", async () => {
    const { conn, store } = harness({
      [journalUrl("r1", 0)]: {
        records: [
          journalRecord(1, "run_started", {
            type: "run_started",
            jobId: "j1",
            runId: "r1",
            seq: 1,
          }),
          journalRecord(
            2,
            "log",
            logWire("j1", "r1", 2, "info", "loading model"),
          ),
          journalRecord(3, "progress", {
            type: "node_event",
            event: "progress",
            jobId: "j1",
            nodeId: "n1",
            seq: 3,
            data: { step: 1, total: 4 },
          }),
          journalRecord(
            4,
            "log",
            logWire(
              "j1",
              "r1",
              4,
              "warning",
              "Expected 3 items; received 1",
              "unpack_count_mismatch",
            ),
          ),
        ],
        latestSeq: 4,
        coalescedBelow: 0,
      },
    });
    await conn.backfillRunLog("r1", "local");
    const logs = store.get(ref("j1"))!.logs;
    expect(logs.map((l) => [l.seq, l.level, l.message])).toEqual([
      [2, "info", "loading model"],
      [4, "warning", "Expected 3 items; received 1"],
    ]);
    expect(store.get(ref("j1"))!.warnings).toEqual([
      expect.objectContaining({
        runtimeNodeId: "n1",
        code: "unpack_count_mismatch",
        message: "Expected 3 items; received 1",
      }),
    ]);
    // Replayed lifecycle/progress records are NOT re-applied here: only the
    // journal's log records flow, job state reconciles through replayJob.
    expect(store.get(ref("j1"))!.status).toBe("queued");
  });

  it("resolves quietly when the server has no journal (404)", async () => {
    const { conn, store, requested } = harness({});
    await conn.backfillRunLog("r-none", "local");
    expect(requested).toEqual([journalUrl("r-none", 0)]);
    expect(store.get(ref("j1"))).toBeUndefined();
  });

  it("pages with an advancing cursor and resumes from it on later calls", async () => {
    const { conn, store, requested } = harness({
      [journalUrl("r2", 0)]: {
        records: [1, 2, 3].map((s) =>
          journalRecord(s, "log", logWire("j2", "r2", s, "info", `m${s}`)),
        ),
        latestSeq: 5,
        coalescedBelow: 0,
      },
      [journalUrl("r2", 3)]: {
        records: [4, 5].map((s) =>
          journalRecord(s, "log", logWire("j2", "r2", s, "info", `m${s}`)),
        ),
        latestSeq: 5,
        coalescedBelow: 0,
      },
      [journalUrl("r2", 5)]: { records: [], latestSeq: 5, coalescedBelow: 0 },
    });
    await conn.backfillRunLog("r2", "local");
    expect(requested).toEqual([journalUrl("r2", 0), journalUrl("r2", 3)]);
    expect(store.get(ref("j2"))!.logs.map((l) => l.seq)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    await conn.backfillRunLog("r2", "local");
    expect(requested).toEqual([
      journalUrl("r2", 0),
      journalUrl("r2", 3),
      journalUrl("r2", 5),
    ]);
    expect(store.get(ref("j2"))!.logs.map((l) => l.seq)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it("backfills when a job is first seen live mid-run (wire seq past 1)", async () => {
    const { conn, store } = harness({
      "http://test/api/jobs/cid/j9": {
        state: "running",
        jobId: "j9",
        jobRef: "r9",
        runId: "r9",
        scope: "local",
      },
      [journalUrl("r9", 0)]: {
        records: [
          journalRecord(
            2,
            "log",
            logWire("j9", "r9", 2, "info", "before reload"),
          ),
        ],
        latestSeq: 7,
        coalescedBelow: 0,
      },
      [journalUrl("r9", 2)]: { records: [], latestSeq: 7, coalescedBelow: 0 },
    });
    conn.ingest(logWire("j9", "r9", 7, "info", "after reload"));
    await vi.waitFor(() => {
      expect(store.get(ref("j9"))!.logs.map((l) => [l.seq, l.message])).toEqual(
        [
          [2, "before reload"],
          [7, "after reload"],
        ],
      );
    });
  });

  it("reconciliation replays the journal for jobs that carry a run identity", async () => {
    const { conn, store } = harness({
      "http://test/api/jobs/cid/j12": {
        state: "running",
        jobId: "j12",
        jobRef: "r12",
        runId: "r12",
        scope: "local",
        nodeStates: { n1: "running" },
      },
      [journalUrl("r12", 0)]: {
        records: [
          journalRecord(
            1,
            "log",
            logWire("j12", "r12", 1, "warning", "missed in gap"),
          ),
        ],
        latestSeq: 1,
        coalescedBelow: 0,
      },
    });
    store.apply({ kind: "started", execution: ref("j12"), timestamp: 0 });
    await reconcileDinksterExecutions(conn, store);
    // The reconcile-launched backfill is fire-and-forget; joining a fresh
    // backfill call settles after it (coalesced onto the in-flight pass, or
    // a quiet no-op pass once it finished).
    await conn.backfillRunLog("r12", "local");
    expect(store.get(ref("j12"))!.logs.map((l) => [l.seq, l.message])).toEqual([
      [1, "missed in gap"],
    ]);
  });

  it("reconciliation completes even when the journal endpoint hangs", async () => {
    const artifacts = [
      {
        nodeId: "n1",
        digest: `blake3:${"a".repeat(64)}`,
        name: "result.png",
        size: 99,
        mediaType: "image/png",
        virtualPath: "output/result.png",
      },
    ];
    const fetchFn: FetchLike = async (url) => {
      if (url.includes("/journal")) return new Promise<never>(() => {}); // never settles
      if (url.endsWith("/api/jobs/cid/j13"))
        return jsonResponse(200, {
          state: "running",
          jobId: "j13",
          jobRef: "r13",
          runId: "r13",
          scope: "local",
          nodeStates: { n1: "running" },
        });
      if (url.endsWith("/api/jobs/cid/j14"))
        return jsonResponse(200, {
          state: "completed",
          nodeStates: { n1: "completed" },
          artifacts,
        });
      throw new Error(`unexpected fetch: ${url}`);
    };
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      fetchFn,
    });
    const store = new ExecutionStore();
    conn.onEvent((e) => store.apply(e));
    // j13 (hung journal) is reconciled before j14: the hang must not stall
    // later jobs or artifact hydration.
    store.apply({ kind: "started", execution: ref("j13"), timestamp: 0 });
    store.apply({ kind: "started", execution: ref("j14"), timestamp: 1 });
    await reconcileDinksterExecutions(conn, store);
    expect(store.get(ref("j14"))).toMatchObject({
      status: "completed",
      artifacts,
      artifactsHydrated: true,
    });
  });
});

// ---------------------------------------------------------------------------
// WebSocket framing
// ---------------------------------------------------------------------------

describe("websocket", () => {
  class FakeWs implements WebSocketLike {
    binaryType = "blob";
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    url = "";
    sent: string[] = [];
    send(data: string): void {
      this.sent.push(data);
    }
    close(): void {
      this.onclose?.({});
    }
  }

  function connected() {
    let ws: FakeWs | undefined;
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "cid",
      webSocketFactory: (url) => {
        ws = new FakeWs();
        ws.url = url;
        return ws;
      },
    });
    const events: NormalizedEvent[] = [];
    conn.onEvent((e) => events.push(e));
    conn.connect();
    return { conn, ws: ws!, events };
  }

  it("delivers an unseen node event to the application subscriber unchanged", () => {
    const { conn, events } = connected();
    conn.ingest({
      type: "node_event",
      jobId: "job-new-event",
      nodeId: "node-1",
      event: "pack.future.telemetry",
      data: { nested: { answer: 42 }, values: [1, 2, 3] },
    });
    expect(events).toEqual([
      {
        kind: "node.event",
        execution: { connection: C0, prompt: "job-new-event" },
        timestamp: expect.any(Number),
        name: "pack.future.telemetry",
        payload: { nested: { answer: 42 }, values: [1, 2, 3] },
        runtimeNodeId: "node-1",
      },
    ]);
  });

  it("authenticates agent HTTP and event WebSocket traffic with the delegation", async () => {
    let ws: FakeWs | undefined;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer delegated-agent",
      );
      expect(new Headers(init?.headers).get("X-Dinkster-Actor-Kind")).toBe(
        "agent",
      );
      if (url.includes("/api/events?clientId="))
        return jsonResponse(400, { error: "websocket-upgrade-required" });
      if (url.endsWith("/api/auth/ws-ticket"))
        return jsonResponse(200, { ticket: "single use" });
      if (url.endsWith("/api/nodes"))
        return jsonResponse(200, liveNodesPayload);
      throw new Error(`unexpected fetch: ${url}`);
    });
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "agent-id",
      token: "delegated-agent",
      actorKind: "agent",
      fetchFn,
      webSocketFactory: (url) => {
        ws = new FakeWs();
        ws.url = url;
        return ws;
      },
    });

    conn.connect();
    await vi.waitFor(() => expect(ws).toBeDefined());
    expect(ws!.url).toBe(
      "ws://test/api/events?clientId=agent-id&ticket=single%20use",
    );
    await conn.fetchSchemas();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    conn.disconnect();
  });

  it("keeps credentialed event preflight requests on the configured HTTP server", async () => {
    let ws: FakeWs | undefined;
    const requested: string[] = [];
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      wsUrl: "wss://events.example/api/events?clientId=agent-id",
      clientId: "agent-id",
      token: "delegation",
      actorKind: "agent",
      fetchFn: async (url) => {
        requested.push(url);
        return url.endsWith("/api/auth/ws-ticket")
          ? jsonResponse(200, { ticket: "single-use" })
          : jsonResponse(400, { error: "websocket-upgrade-required" });
      },
      webSocketFactory: (url) => {
        ws = new FakeWs();
        ws.url = url;
        return ws;
      },
    });

    conn.connect();
    await vi.waitFor(() => expect(ws).toBeDefined());
    expect(requested).toEqual([
      "http://test/api/events?clientId=agent-id",
      "http://test/api/auth/ws-ticket",
    ]);
    expect(ws!.url).toBe(
      "wss://events.example/api/events?clientId=agent-id&ticket=single-use",
    );
    conn.disconnect();
  });

  it.each(["events", "ws-ticket"] as const)(
    "stops before opening or retrying when %s denies a session delegation",
    async (operation) => {
      const scheduled: (() => void)[] = [];
      const problems: Diagnostic[] = [];
      const webSocketFactory = vi.fn(() => new FakeWs());
      const conn = new DinksterConnection({
        id: C0,
        baseUrl: "http://test",
        clientId: "agent-id",
        token: "session-delegation",
        actorKind: "agent",
        fetchFn: async (url) =>
          operation === "ws-ticket" && url.includes("/api/events?")
            ? jsonResponse(400, { error: "websocket-upgrade-required" })
            : jsonResponse(403, {
                error: "delegation-session-required",
                message: "this delegation is limited to session s1",
              }),
        webSocketFactory,
        scheduleFn: (callback) => {
          scheduled.push(callback);
          return callback;
        },
        cancelFn: () => {},
      });
      conn.onProblem((problem) => problems.push(problem));

      conn.connect();
      await vi.waitFor(() => expect(conn.status.get()).toBe("disconnected"));
      expect(webSocketFactory).not.toHaveBeenCalled();
      expect(scheduled).toEqual([]);
      expect(problems).toEqual([
        expect.objectContaining({
          code: `execution.${operation}.delegation-session-required`,
          message: "this delegation is limited to session s1",
          data: {
            status: 403,
            code: "delegation-session-required",
            operation,
          },
        }),
      ]);
    },
  );

  it.each(["events", "ws-ticket"] as const)(
    "retries a transient %s failure instead of retiring the connection",
    async (operation) => {
      const scheduled: (() => void)[] = [];
      let refused = false;
      let socket: FakeWs | undefined;
      const conn = new DinksterConnection({
        id: C0,
        baseUrl: "http://test",
        clientId: "agent-id",
        token: "delegation",
        actorKind: "agent",
        fetchFn: async (url) => {
          const ticket = url.endsWith("/api/auth/ws-ticket");
          if (!refused && ticket === (operation === "ws-ticket")) {
            refused = true;
            return jsonResponse(503, {
              error: "service-unavailable",
              message: "Restarting",
            });
          }
          return ticket
            ? jsonResponse(200, { ticket: "single-use" })
            : jsonResponse(400, {
                error: "invalid-request",
                message: "Upgrade required",
              });
        },
        webSocketFactory: () => (socket = new FakeWs()),
        scheduleFn: (callback) => {
          scheduled.push(callback);
          return callback;
        },
        cancelFn: () => {},
      });
      conn.connect();
      await vi.waitFor(() => expect(scheduled).toHaveLength(1));
      expect(conn.status.get()).toBe("reconnecting");
      expect(socket).toBeUndefined();
      scheduled.shift()!();
      await vi.waitFor(() => expect(socket).toBeDefined());
      socket!.onopen?.({});
      expect(conn.status.get()).toBe("connected");
      conn.disconnect();
    },
  );

  it("makes authorization loss on reconnect terminal and observable", async () => {
    const scheduled: (() => void)[] = [];
    const sockets: FakeWs[] = [];
    const problems: Diagnostic[] = [];
    let preflights = 0;
    const conn = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "agent-id",
      token: "delegation",
      actorKind: "agent",
      fetchFn: async (url) => {
        if (url.includes("/api/events?clientId=")) {
          preflights += 1;
          return preflights === 1
            ? jsonResponse(400, { error: "websocket-upgrade-required" })
            : jsonResponse(401, {
                error: "authentication-required",
                message: "delegation expired",
              });
        }
        return jsonResponse(200, { ticket: "single-use" });
      },
      webSocketFactory: (url) => {
        const ws = new FakeWs();
        ws.url = url;
        sockets.push(ws);
        return ws;
      },
      scheduleFn: (callback) => {
        scheduled.push(callback);
        return callback;
      },
      cancelFn: () => {},
    });
    conn.onProblem((problem) => problems.push(problem));
    conn.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.onopen?.({});
    sockets[0]!.onclose?.({});
    expect(scheduled).toHaveLength(1);

    scheduled.shift()!();
    await vi.waitFor(() => expect(conn.status.get()).toBe("disconnected"));
    expect(sockets).toHaveLength(1);
    expect(scheduled).toEqual([]);
    expect(problems).toEqual([
      expect.objectContaining({
        code: "execution.events.authentication-required",
        message: "delegation expired",
        data: {
          status: 401,
          code: "authentication-required",
          operation: "events",
        },
      }),
    ]);
  });

  it("routes text frames through the native normalizer", () => {
    const { ws, events } = connected();
    ws.onopen?.({});
    ws.onmessage?.({
      data: JSON.stringify({
        type: "job_state",
        jobId: "j1",
        runId: "r1",
        state: "running",
      }),
    });
    ws.onmessage?.({
      data: JSON.stringify({ type: "run_started", runId: "r1" }),
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe("started");
    expect(events[0]).toMatchObject({ execution: ref("j1") });
  });

  it("routes schema_changed control frames to listeners", () => {
    const { ws, events } = connected();
    ws.onopen?.({});
    ws.onmessage?.({
      data: JSON.stringify({ type: "schema_changed", epoch: 4 }),
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "schemaChanged",
      connection: C0,
      epoch: 4,
    });
  });

  it.each([
    {
      message: { type: "mounts_changed" },
      mountsExpected: 1,
      libraryExpected: 0,
      kindsExpected: undefined,
    },
    {
      message: { type: "library_changed" },
      mountsExpected: 1,
      libraryExpected: 1,
      kindsExpected: undefined,
    },
    {
      message: { type: "library_changed", kinds: ["project"] },
      mountsExpected: 0,
      libraryExpected: 1,
      kindsExpected: ["project"],
    },
    {
      message: { type: "library_changed", kinds: ["project", "observation"] },
      mountsExpected: 0,
      libraryExpected: 1,
      kindsExpected: ["project", "observation"],
    },
    {
      message: { type: "library_changed", kinds: ["permissions", "grant"] },
      mountsExpected: 1,
      libraryExpected: 1,
      kindsExpected: ["permissions", "grant"],
    },
    {
      message: { type: "library_changed", kinds: ["grant", 3] },
      mountsExpected: 1,
      libraryExpected: 1,
      kindsExpected: undefined,
    },
  ])(
    "routes snapshot notification %j without emitting asset or execution data",
    ({ message, mountsExpected, libraryExpected, kindsExpected }) => {
      const { conn, ws, events } = connected();
      let mounts = 0;
      let library = 0;
      let kinds: readonly string[] | undefined;
      const unsubscribeMounts = conn.onMountsChanged(() => {
        mounts++;
      });
      const unsubscribeLibrary = conn.onLibraryChanged((changed) => {
        library++;
        kinds = changed;
      });
      ws.onopen?.({});
      ws.onmessage?.({ data: JSON.stringify(message) });
      expect(mounts).toBe(mountsExpected);
      expect(library).toBe(libraryExpected);
      expect(kinds).toEqual(kindsExpected);
      expect(events).toEqual([]);
      unsubscribeMounts();
      unsubscribeLibrary();
      ws.onmessage?.({ data: JSON.stringify(message) });
      expect(mounts).toBe(mountsExpected);
      expect(library).toBe(libraryExpected);
      conn.disconnect();
    },
  );

  it("decodes self-describing binary frames into attributed previews", () => {
    const { ws, events } = connected();
    ws.onopen?.({});
    const header = new TextEncoder().encode(
      JSON.stringify({
        type: "node_event",
        event: "preview",
        jobId: "j1",
        nodeId: "p",
        data: { mime: "image/jpeg" },
      }),
    );
    const blob = new Uint8Array([1, 2, 3]);
    const frame = new Uint8Array(4 + header.length + blob.length);
    new DataView(frame.buffer).setUint32(0, header.length, false);
    frame.set(header, 4);
    frame.set(blob, 4 + header.length);
    ws.onmessage?.({ data: frame.buffer });
    expect(events).toHaveLength(1);
    const preview = events[0]!;
    if (preview.kind !== "preview")
      throw new Error(`expected preview, got ${preview.kind}`);
    expect(preview.runtimeNodeId).toBe("p");
    expect(preview.channel).toBe("image/jpeg");
    expect(new Uint8Array(preview.payload as ArrayBuffer)).toEqual(blob);
  });

  it("ignores malformed text frames without crashing", () => {
    const { ws, events } = connected();
    ws.onopen?.({});
    ws.onmessage?.({ data: "{not json" });
    ws.onmessage?.({ data: JSON.stringify({ noType: true }) });
    expect(events).toEqual([]);
  });
});

describe("workflow library wire", () => {
  const DIGEST = "blake3:" + "a".repeat(64);
  it.each(["disconnect", "account change"])(
    "discards held upload proof after %s and permits fresh proof",
    async (cancel) => {
      vi.useFakeTimers();
      const browser = { location: { origin: "https://editor.example" } };
      Object.assign(browser, { top: browser, self: browser });
      vi.stubGlobal("window", browser);
      vi.stubGlobal("fetch", async () =>
        jsonResponse(200, { proof: "private-proof" }),
      );
      let enter!: () => void;
      let release!: (response: Response) => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const held = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const limits = {
        generic: 16777216,
        "media/image": 268435456,
        "media/audio": 1073741824,
        "media/video": 1073741824,
        "media/model3d": 1073741824,
        "data/latent": 1073741824,
      };
      let revision = "local";
      let hold = true;
      const conn = new DinksterConnection({
        id: C0,
        baseUrl: "https://engine.example",
        clientId: "proof",
        webSocketFactory: () => ({
          binaryType: "",
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send() {},
          close() {},
        }),
        fetchFn: async (url, init) => {
          if (url.endsWith("/api/account"))
            return jsonResponse(200, {
              available: true,
              canStartSignIn: true,
              signInUnavailableReason: null,
              signedIn: false,
              profile: null,
              signIn: { state: "idle" },
              principalRevision: revision,
            });
          if (url.endsWith("/local-upload-challenge"))
            return jsonResponse(200, { challenge: "challenge", port: 54321 });
          if (url.endsWith("/local-upload-redeem")) {
            if (hold) {
              enter();
              return held;
            }
            return jsonResponse(200, {
              capability: "fresh-capability",
              expiresIn: 300,
            });
          }
          const proved = new Headers(init?.headers).get(
            "X-Dinkster-Local-Upload",
          );
          return jsonResponse(
            200,
            currentNodesPayload({
              version: "test",
              localUploadProof: true,
              uploadLimits: proved ? {} : limits,
              uploadLimitsPartial: !!proved,
              uploadLimitsDefault: limits,
            }),
          );
        },
      });
      try {
        conn.connect();
        await conn.api.identity.account();
        const pending = conn.fetchSchemas();
        await entered;
        if (cancel === "disconnect") conn.disconnect();
        else {
          revision = "verified-account";
          await conn.api.identity.account();
        }
        release(
          jsonResponse(200, { capability: "stale-capability", expiresIn: 300 }),
        );
        if (cancel === "disconnect")
          expect((await pending).uploadLimits).toEqual(limits);
        else
          await expect(pending).rejects.toThrow(
            "schema fetch invalidated by server reconnect",
          );
        const generation = conn.uploadPolicyGeneration.get();
        await vi.advanceTimersByTimeAsync(300000);
        expect(conn.uploadPolicyGeneration.get()).toBe(generation);
        hold = false;
        conn.connect();
        expect((await conn.fetchSchemas()).uploadLimits).toEqual({});
      } finally {
        conn.disconnect();
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    },
  );
  it("renews an expiring upload proof without announcing a policy change unless renewal fails", async () => {
    vi.useFakeTimers();
    const browser = { location: { origin: "https://editor.example" } };
    Object.assign(browser, { top: browser, self: browser });
    vi.stubGlobal("window", browser);
    vi.stubGlobal("fetch", async () =>
      jsonResponse(200, { proof: "private-proof" }),
    );
    let leases = 0;
    let catalogReads = 0;
    let renewable = true;
    let received: RequestInit | undefined;
    const conn = new DinksterConnection({
      id: asConnectionId("proof"),
      baseUrl: "https://engine.example",
      clientId: "proof",
      fetchFn: async (url, init) => {
        if (url.endsWith("/local-upload-challenge"))
          return renewable
            ? jsonResponse(200, { challenge: "challenge", port: 54321 })
            : jsonResponse(403, {});
        if (url.endsWith("/local-upload-redeem"))
          return jsonResponse(200, {
            capability: `capability-${++leases}`,
            expiresIn: 300,
          });
        if (url.endsWith("/api/nodes")) {
          catalogReads += 1;
          return jsonResponse(
            200,
            currentNodesPayload({
              version: "test",
              localUploadProof: true,
              uploadLimits: {},
              uploadLimitsPartial: true,
              uploadLimitsDefault: {},
            }),
          );
        }
        received = init;
        return jsonResponse(201, { digest: DIGEST });
      },
    });
    try {
      await conn.fetchSchemas();
      const generation = conn.uploadPolicyGeneration.get();
      const reads = catalogReads;
      await vi.advanceTimersByTimeAsync(270000);
      expect(leases).toBe(2);
      expect(conn.uploadPolicyGeneration.get()).toBe(generation);
      expect(catalogReads).toBe(reads);
      await conn.uploadAsset("bytes");
      expect(
        new Headers(received?.headers).get("X-Dinkster-Local-Upload"),
      ).toBe("capability-2");
      renewable = false;
      await vi.advanceTimersByTimeAsync(270000);
      expect(conn.uploadPolicyGeneration.get()).toBe(generation + 1);
      await vi.advanceTimersByTimeAsync(600000);
      expect(conn.uploadPolicyGeneration.get()).toBe(generation + 1);
    } finally {
      conn.disconnect();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  it.each([true, false, 400, 403])(
    "keeps File streaming and persistent policy safe with local proof=%s",
    async (local) => {
      const browser = { location: { origin: "https://editor.example" } };
      Object.assign(browser, { top: browser, self: browser });
      vi.stubGlobal("window", browser);
      vi.stubGlobal("fetch", async () => {
        if (!local) throw new TypeError("loopback listener unavailable");
        return jsonResponse(200, { proof: "private-proof" });
      });
      const limits = {
        generic: 16777216,
        "media/image": 268435456,
        "media/audio": 1073741824,
        "media/video": 1073741824,
        "media/model3d": 1073741824,
        "data/latent": 1073741824,
      };
      let kept: DinksterNodesPayload | undefined;
      const file = new File(["file"], "example.bin");
      Object.defineProperty(file, "arrayBuffer", {
        value: () => {
          throw new Error("must stream");
        },
      });
      let received: RequestInit | undefined;
      const conn = new DinksterConnection({
        id: asConnectionId("proof"),
        baseUrl: "https://engine.example",
        clientId: "proof",
        keepSchemas: (payload) => {
          kept = payload;
        },
        fetchFn: async (url, init) => {
          if (url.endsWith("/local-upload-challenge"))
            return typeof local === "number"
              ? jsonResponse(local, {})
              : jsonResponse(200, { challenge: "challenge", port: 54321 });
          if (url.endsWith("/local-upload-redeem"))
            return jsonResponse(200, {
              capability: "upload-capability",
              expiresIn: 300,
            });
          if (url.endsWith("/api/nodes")) {
            const proved = new Headers(init?.headers).has(
              "X-Dinkster-Local-Upload",
            );
            return jsonResponse(
              200,
              currentNodesPayload({
                version: "test",
                localUploadProof: true,
                uploadLimits: proved ? {} : limits,
                uploadLimitsPartial: proved,
                uploadLimitsDefault: limits,
              }),
            );
          }
          received = init;
          return jsonResponse(201, { digest: DIGEST });
        },
      });
      const failures: string[] = [];
      const unsubscribe = subscribeRequestFailures((failure) =>
        failures.push(failure.message),
      );
      try {
        expect((await conn.fetchSchemas()).uploadLimits).toEqual(
          local === true ? {} : limits,
        );
        expect(
          (kept?.dinkster as { uploadLimits?: unknown }).uploadLimits,
        ).toEqual(limits);
        await expect(conn.uploadAsset(file)).resolves.toBe(DIGEST);
        expect(received?.body).toBe(file);
        expect(
          new Headers(received?.headers).get("X-Dinkster-Local-Upload"),
        ).toBe(local === true ? "upload-capability" : null);
        expect(failures).toEqual([]);
      } finally {
        unsubscribe();
        conn.disconnect();
        vi.unstubAllGlobals();
      }
    },
  );
  const MEDIA_ASSET = {
    digest: DIGEST,
    name: "server-name.png",
    size: 4,
    mediaType: "image/png",
    virtualPath: "",
  };
  const record = {
    id: "r1",
    scope: "local",
    name: "My Flow",
    digest: DIGEST,
    mediaType: "application/x-dinkster-workflow+json",
    labels: ["workflow"],
    created: 1.5,
    modified: 2.5,
    revision: 1,
  };
  const imageDependency = {
    resourceId: "r0",
    digest: "blake3:" + "b".repeat(64),
    byteSize: 70,
    mediaType: "image/png",
    width: 2,
    height: 1,
    colorSpace: "srgb",
    channelDepth: 8,
    alphaMode: "straight",
  };

  it("uploadAsset throws on failure (e.g. a server without --library-root)", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(404, { error: "unknown" }),
    );
    await expect(conn.uploadAsset("x")).rejects.toThrow("404");
  });

  it("reads immutable ImageDocument dependency manifests and rejects mismatches", async () => {
    const { conn, requests } = submitHarness(() =>
      jsonResponse(200, {
        digest: DIGEST,
        dependencies: [imageDependency],
      }),
    );
    await expect(conn.fetchImageDocumentDependencies(DIGEST)).resolves.toEqual([
      imageDependency,
    ]);
    expect(requests[0]!.url).toContain(
      `/api/assets/${encodeURIComponent(DIGEST)}/dependencies`,
    );

    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    await expect(
      missing.fetchImageDocumentDependencies(DIGEST),
    ).resolves.toBeUndefined();
    const { conn: mismatch } = submitHarness(() =>
      jsonResponse(200, {
        digest: "blake3:" + "f".repeat(64),
        dependencies: [imageDependency],
      }),
    );
    await expect(
      mismatch.fetchImageDocumentDependencies(DIGEST),
    ).rejects.toThrow("malformed");
  });

  it("renders an adopted ImageDocument and validates exact provenance", async () => {
    const outputDigest = "blake3:" + "f".repeat(64);
    const provenance = {
      documentDigest: DIGEST,
      selector: "layer:l1",
      profile: "dinkster-image-document-v2-cpu-reference",
      rendererContract: "2;pillow=12.1.1;jpeg=9.0;webp=1.6.0",
      encoding: "image/png;dinkster-canonical=1",
      source: {
        digest: DIGEST,
        mediaType: IMAGE_DOCUMENT_MEDIA_TYPE,
        dependencies: [imageDependency],
      },
      output: {
        digest: outputDigest,
        byteSize: 123,
        mediaType: "image/png",
        width: 8,
        height: 4,
        encoding: "image/png;dinkster-canonical=1",
      },
    };
    const asset = {
      digest: outputDigest,
      name: "image-document-render.png",
      size: 123,
      mediaType: "image/png",
      virtualPath: "",
    };
    const { conn, requests } = submitHarness(() =>
      jsonResponse(201, {
        cacheKey: "blake3:" + "e".repeat(64),
        cached: false,
        asset,
        provenance,
      }),
    );
    await expect(
      conn.renderImageDocument(DIGEST, {
        scope: "local",
        selector: "layer:l1",
      }),
    ).resolves.toEqual({
      cacheKey: "blake3:" + "e".repeat(64),
      cached: false,
      asset,
      provenance,
    });
    const request = requests[0]!;
    expect(new URL(request.url).pathname).toBe(
      `/api/assets/${encodeURIComponent(DIGEST)}/render`,
    );
    expect(new URL(request.url).searchParams.get("scope")).toBe("local");
    expect(JSON.parse(request.init?.body as string)).toEqual({
      selector: "layer:l1",
      profile: "dinkster-image-document-v2-cpu-reference",
    });

    const { conn: malformed } = submitHarness(() =>
      jsonResponse(200, {
        cacheKey: "blake3:" + "e".repeat(64),
        cached: true,
        asset: { ...asset, size: 124 },
        provenance,
      }),
    );
    await expect(
      malformed.renderImageDocument(DIGEST, {
        scope: "local",
        selector: "layer:l1",
      }),
    ).rejects.toThrow("malformed");
    const { conn: wrongSelector } = submitHarness(() =>
      jsonResponse(200, {
        cacheKey: "blake3:" + "e".repeat(64),
        cached: true,
        asset,
        provenance: { ...provenance, selector: "composite" },
      }),
    );
    await expect(
      wrongSelector.renderImageDocument(DIGEST, {
        scope: "local",
        selector: "layer:l1",
      }),
    ).rejects.toThrow("malformed");
    const { conn: oldProfile } = submitHarness(() =>
      jsonResponse(200, {
        cacheKey: "blake3:" + "e".repeat(64),
        cached: true,
        asset,
        provenance: {
          ...provenance,
          profile: "dinkster-image-document-v1-cpu-reference",
        },
      }),
    );
    await expect(
      oldProfile.renderImageDocument(DIGEST, {
        scope: "local",
        selector: "layer:l1",
      }),
    ).rejects.toThrow("malformed");
  });

  it.each(["named", "media"] as const)(
    "%s upload preserves the project destination and collision-safe server reference",
    async (route) => {
      const body = new File(["different bytes"], "proof.png", {
        type: "image/png",
      });
      const asset = {
        ...MEDIA_ASSET,
        name: "proof (2).png",
        size: 19,
        virtualPath: "mounts/imports/plates/scene A/proof (2).png",
      };
      let uploaded = false;
      const { conn, requests } = submitHarness((url) => {
        if (new URL(url).pathname === "/api/mounts")
          return jsonResponse(200, {
            mounts: [
              {
                id: "imports",
                mode: "readwrite",
                state: "ready",
                entryCount: uploaded ? 1 : 0,
                kinds: uploaded ? ["media/image"] : [],
              },
            ],
            mountChangesAllowed: true,
          });
        uploaded = true;
        return jsonResponse(201, {
          digest: DIGEST,
          asset: { ...asset, hostPath: "/private/not-an-asset-field" },
          kind: "media/image",
        });
      }, "project-b");
      expect((await conn.listMounts())[0]?.kinds).toEqual([]);
      const controller = new AbortController();
      const options = {
        scope: "team",
        name: body.name,
        mount: "imports",
        folder: "plates/scene A",
        signal: controller.signal,
      };
      const result =
        route === "named"
          ? await conn.uploadNamedAsset(body, options)
          : await conn.uploadMediaAsset(body, {
              ...options,
              kind: "media/image",
            });
      expect(result).toEqual(asset);
      expect((await conn.listMounts())[0]?.kinds).toEqual(["media/image"]);
      const request = requests.find(
        (request) => request.init?.method === "POST",
      )!;
      const url = new URL(request.url);
      expect(url.pathname).toBe(
        route === "named" ? "/api/assets" : "/api/assets/media",
      );
      expect(Object.fromEntries(url.searchParams)).toEqual({
        scope: "team",
        project: "project-b",
        name: "proof.png",
        mount: "imports",
        folder: "plates/scene A",
        ...(route === "media" ? { kind: "media/image" } : {}),
      });
      expect(request.init?.body).toBe(body);
      expect(request.init?.signal).toBe(controller.signal);
    },
  );

  it.each([
    { digest: "blake3:" + "b".repeat(64), asset: MEDIA_ASSET },
    { digest: DIGEST, asset: { ...MEDIA_ASSET, virtualPath: undefined } },
    { digest: DIGEST },
  ])(
    "named upload rejects a malformed or inconsistent server reference",
    async (payload) => {
      const { conn } = submitHarness(() => jsonResponse(201, payload));
      await expect(
        conn.uploadNamedAsset(new File(["x"], "x"), {
          scope: "local",
          name: "x",
        }),
      ).rejects.toThrow("malformed response");
    },
  );

  it("named upload surfaces a rejected destination without retrying into the vault", async () => {
    const { conn, requests } = submitHarness(() =>
      jsonResponse(403, { error: "asset-media-destination-forbidden", message: "read-only mount" }),
    );
    await expect(
      conn.uploadNamedAsset(new File(["x"], "x"), {
        scope: "local",
        name: "x",
        mount: "readonly",
      }),
    ).rejects.toMatchObject({ status: 403, code: "asset-media-destination-forbidden", serverMessage: "read-only mount" });
    expect(requests).toHaveLength(1);
  });

  it.each([
    { state: "unknown", header: undefined, sent: [true, true, true] },
    { state: "uncapped", header: { uploadLimits: null }, sent: [true, true, true] },
    { state: "no uploads", header: {}, sent: [false, false, false] },
    {
      state: "finite caps",
      header: {
        uploadLimits: {
          generic: 4, "media/image": 8, "media/audio": 4, "media/video": 4, "media/model3d": 4, "data/latent": 2,
        },
      },
      // 5 bytes: over the generic and latent caps, under the image cap.
      sent: [true, false, false],
    },
  ])("byte uploads follow the live catalog's admission ($state)", async ({ header, sent }) => {
    const body = new File(["12345"], "x.png", { type: "image/png" });
    const { conn, requests } = submitHarness((url) =>
      url.includes("/api/nodes")
        ? jsonResponse(200, currentNodesPayload({ version: "test", ...header }))
        : jsonResponse(201, { asset: MEDIA_ASSET, kind: "media/image" }),
    );
    if (header !== undefined) await conn.fetchSchemas();
    const uploads = [
      () => conn.uploadMediaAsset(body, { scope: "local", kind: "media/image", name: "x.png" }),
      () => conn.uploadNamedAsset(body, { scope: "local", name: "x.png" }),
      () => conn.uploadLatentAsset(body, { scope: "local", name: "x.latent" }),
    ];
    for (const [index, upload] of uploads.entries()) {
      const before = requests.length;
      const outcome = await upload().then(() => "sent", (error: unknown) => error);
      if (sent[index]) {
        expect(requests.length).toBeGreaterThan(before);
      } else {
        expect(outcome).toBeInstanceOf(UploadRefusal);
        expect((outcome as UploadRefusal).code).toBe(
          header?.uploadLimits === undefined ? "uploads-unavailable" : "request-entity-too-large",
        );
        expect(requests).toHaveLength(before);
      }
    }
  });

  it.each([
    { state: "no uploads", header: {}, code: "uploads-unavailable" },
    {
      state: "a smaller cap",
      header: { uploadLimits: { generic: 16, "media/image": 4, "media/audio": 16, "media/video": 16, "media/model3d": 16, "data/latent": 16 } },
      code: "request-entity-too-large",
    },
  ])("refuses the bytes when a catalog with $state arrives during upload proof", async ({ header, code }) => {
    const browser = { location: { origin: "http://localhost:4555" } };
    Object.assign(browser, { top: browser, self: browser });
    vi.stubGlobal("window", browser);
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => { resolve = done });
      return { promise, resolve };
    };
    const catalogEntered = deferred<void>(), catalog = deferred<Response>();
    const proofEntered = deferred<void>(), proof = deferred<Response>();
    let holdCatalog = false;
    let holdProof = false;
    const posted: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      if (url.includes("/api/nodes")) {
        if (!holdCatalog) return jsonResponse(200, currentNodesPayload({ version: "test", uploadLimits: null, localUploadProof: true }));
        catalogEntered.resolve();
        return catalog.promise;
      }
      if (url.endsWith("/local-upload-challenge")) {
        // A failed proof leaves ordinary policy in force and is tried again.
        if (!holdProof) return jsonResponse(500, {});
        proofEntered.resolve();
        return proof.promise;
      }
      posted.push(url);
      return jsonResponse(201, { asset: MEDIA_ASSET, kind: "media/image" });
    };
    const conn = new DinksterConnection({ id: C0, baseUrl: "http://localhost:4555", clientId: "cid", fetchFn });
    try {
      await conn.fetchSchemas();
      holdCatalog = true;
      const refresh = conn.fetchSchemas();
      await catalogEntered.promise;
      // Admitted under the uncapped catalog; the upload then waits on its proof.
      holdProof = true;
      const upload = conn.uploadMediaAsset(new File(["12345"], "x.png", { type: "image/png" }), { scope: "local", kind: "media/image", name: "x.png" });
      await proofEntered.promise;
      catalog.resolve(jsonResponse(200, currentNodesPayload({ version: "test", ...header })));
      await refresh;
      expect(conn.uploadAdmission("media/image")).toEqual(code === "uploads-unavailable" ? { uploads: false, maxBytes: undefined } : { uploads: true, maxBytes: 4 });
      proof.resolve(jsonResponse(403, {}));
      await expect(upload).rejects.toMatchObject({ name: "UploadRefusal", code });
      expect(posted).toEqual([]);
    } finally {
      conn.disconnect();
      vi.unstubAllGlobals();
    }
  });

  it("uploadMediaAsset sends a video File directly without reading or copying it in JavaScript", async () => {
    const body = new File(
      [new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])],
      "clip.webm",
      { type: "video/webm" },
    );
    const read = vi.spyOn(body, "arrayBuffer");
    const asset = {
      ...MEDIA_ASSET,
      name: "clip.webm",
      mediaType: "video/webm",
    };
    const { conn, requests } = submitHarness(() =>
      jsonResponse(201, {
        asset,
        kind: "media/video",
      }),
    );
    await expect(
      conn.uploadMediaAsset(body, {
        scope: "local",
        kind: "media/video",
        name: "clip.webm",
      }),
    ).resolves.toEqual(asset);
    expect(requests[0]?.init?.body).toBe(body);
    expect(new Headers(requests[0]?.init?.headers).get("Content-Type")).toBe(
      "video/webm",
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("fetchAssetText returns bytes as text, undefined on a miss", async () => {
    const { conn, requests } = submitHarness((url) =>
      url.includes("/api/assets/")
        ? new Response('{"a":1}', { status: 200 })
        : undefined,
    );
    expect(await conn.fetchAssetText(DIGEST)).toBe('{"a":1}');
    expect(requests[0]?.url).toBe(
      `http://test/api/assets/${encodeURIComponent(DIGEST)}`,
    );
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(await missing.fetchAssetText(DIGEST)).toBeUndefined();
  });

  it("fetchAssetBytes returns binary bytes without text decoding", async () => {
    const { conn } = submitHarness(
      () => new Response(new Uint8Array([0, 255, 17])),
    );
    expect(new Uint8Array((await conn.fetchAssetBytes(DIGEST))!)).toEqual(
      new Uint8Array([0, 255, 17]),
    );
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(await missing.fetchAssetBytes(DIGEST)).toBeUndefined();
  });

  it("reads metadata in the selected scope without cached authority or a scope fallback", async () => {
    const answer = {
      digest: DIGEST,
      metadata: { facts: { width: 13, height: 7, frames: 1 } },
    };
    let status = 200;
    const { conn, requests } = submitHarness(() =>
      jsonResponse(status, status === 200 ? answer : {}),
    );
    const controller = new AbortController();
    await expect(
      conn.fetchAssetMetadata(DIGEST, {
        scope: "shared:board/A & B",
        signal: controller.signal,
      }),
    ).resolves.toEqual(answer);
    expect(requests[0]).toEqual({
      url: `http://test/api/assets/${encodeURIComponent(DIGEST)}/metadata?scope=shared%3Aboard%2FA+%26+B`,
      init: { method: "GET", cache: "no-store", signal: controller.signal, expectedStatuses: [404, 415, 501] },
    });
    status = 404;
    await expect(
      conn.fetchAssetMetadata(DIGEST, { scope: "shared:board/B" }),
    ).resolves.toBeUndefined();
    status = 403;
    await expect(
      conn.fetchAssetMetadata(DIGEST, { scope: "shared:board/B" }),
    ).rejects.toThrow("403");
    expect(requests).toHaveLength(3);
    expect(
      requests
        .slice(1)
        .map(({ url }) => new URL(url).searchParams.get("scope")),
    ).toEqual(["shared:board/B", "shared:board/B"]);
    status = 400;
    await expect(
      conn.fetchAssetMetadata(DIGEST, { scope: "" }),
    ).rejects.toThrow("400");
    expect(new URL(requests.at(-1)!.url).searchParams.get("scope")).toBe("");
    status = 200;
    await expect(conn.fetchAssetMetadata(DIGEST)).resolves.toEqual(answer);
    expect(requests.at(-1)).toEqual({
      url: `http://test/api/assets/${encodeURIComponent(DIGEST)}/metadata`,
      init: { method: "GET", expectedStatuses: [404, 415, 501] },
    });
    const { conn: cancelled } = submitHarness((_url, init) => {
      init?.signal?.throwIfAborted();
      return jsonResponse(200, answer);
    });
    controller.abort(new Error("file context retired"));
    await expect(
      cancelled.fetchAssetMetadata(DIGEST, {
        scope: "shared:board/A",
        signal: controller.signal,
      }),
    ).rejects.toThrow("file context retired");
  });

  it("cancels an asset byte read while the response body is pending", async () => {
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { conn } = submitHarness(
      (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(init.signal?.reason),
                { once: true },
              );
            },
            pull() {
              started();
            },
          }),
        ),
    );
    const abort = new AbortController();
    const bytes = conn.fetchAssetBytes(DIGEST, abort.signal);
    const rejected = expect(bytes).rejects.toThrow("Preview closed");
    await reading;
    abort.abort(new Error("Preview closed"));
    await rejected;
  });

  it("reads local bindings without digest identity or browser caching and propagates cancellation", async () => {
    const { conn, requests } = submitHarness(
      () => new Response(new Uint8Array([251, 0, 17])),
    );
    const abort = new AbortController();
    expect(
      new Uint8Array(
        (await conn.fetchLocalAssetBytes(
          "binding/?scope=public",
          abort.signal,
        ))!,
      ),
    ).toEqual(new Uint8Array([251, 0, 17]));
    expect(requests[0]).toEqual({
      url: "http://test/api/assets/local/binding%2F%3Fscope%3Dpublic",
      init: { method: "GET", cache: "no-store", signal: abort.signal, expectedStatuses: [404] },
    });
    const { conn: revoked } = submitHarness(() => jsonResponse(404, {}));
    expect(await revoked.fetchLocalAssetBytes("revoked")).toBeUndefined();
    const { conn: denied } = submitHarness(() => jsonResponse(403, {}));
    await expect(denied.fetchLocalAssetBytes("denied")).rejects.toThrow("403");
    const { conn: cancelled } = submitHarness((_url, init) => {
      init?.signal?.throwIfAborted();
      return new Response();
    });
    abort.abort();
    await expect(
      cancelled.fetchLocalAssetBytes("cancelled", abort.signal),
    ).rejects.toThrow();
  });

  it("reads explicit managed identity without caching and preserves standalone null", async () => {
    const environment = { id: "0123456789abcdef".repeat(2), snapshot: "17" };
    const { conn, requests } = submitHarness(() =>
      jsonResponse(200, { environment }),
    );
    const controller = new AbortController();
    expect(await conn.activeEnvironment(controller.signal)).toEqual(
      environment,
    );
    expect(requests[0]).toEqual({
      url: "http://test/api/environment",
      init: { method: "GET", cache: "no-store", signal: controller.signal },
    });
    const { conn: standalone } = submitHarness(() =>
      jsonResponse(200, { environment: null }),
    );
    expect(await standalone.activeEnvironment()).toBeNull();
    const { conn: denied } = submitHarness(() => jsonResponse(403, {}));
    await expect(denied.activeEnvironment()).rejects.toThrow("403");
  });

  it.each([
    {},
    { environment: [] },
    { environment: { id: "main", snapshot: "1" } },
    { environment: { id: "a".repeat(32), snapshot: "0" } },
    { environment: { id: "a".repeat(32), snapshot: 2 } },
  ])(
    "rejects malformed managed identity rather than treating it as standalone",
    async (body) => {
      const { conn } = submitHarness(() => jsonResponse(200, body));
      await expect(conn.activeEnvironment()).rejects.toThrow(
        "Malformed active environment",
      );
    },
  );

  it.each([
    ["p-film", { project: "p-film" }],
    [undefined, {}],
  ] as const)(
    "creates a library record in the window project (%s), or leaves the project to the engine without one",
    async (project, sent) => {
      const record = {
        id: "r1",
        scope: "local",
        name: "Grain",
        digest: `blake3:${"a".repeat(64)}`,
        mediaType: "application/x-dinkster-workflow+json",
        labels: ["workflow"],
        folder: "",
        created: 1,
        modified: 1,
        revision: 1,
      };
      const { conn, requests } = submitHarness(
        () => jsonResponse(201, record),
        project,
      );
      await conn.createLibraryRecord({
        scope: "local",
        name: "Grain",
        digest: record.digest,
        mediaType: record.mediaType,
        labels: ["workflow"],
      });
      expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
        scope: "local",
        name: "Grain",
        digest: record.digest,
        mediaType: record.mediaType,
        labels: ["workflow"],
        ...sent,
      });
    },
  );

  it.each([
    undefined,
    null,
    {
      id: "stable-environment",
      lastSnapshot: "17",
      lastRunAt: "2026-11-19T15:00:00Z",
    },
    { id: "fork-environment", lastSnapshot: null, lastRunAt: null },
  ])(
    "reads paginated engine projects and preserves library authority during registration and rename (%j)",
    async (environment) => {
      const project = {
        id: "p-film",
        uid: "48bb018e-5b17-4e68-bd81-c6412c4bcd72",
        name: "Engine name",
        created: "2026-11-18T12:34:56Z",
        revision: 7,
        deleted: false,
        lastOpenedAt: environment === null ? null : "2026-11-20T15:00:00Z",
        ...(environment === null
          ? {}
          : { filesFolder: "/home/u/Dinkster/projects/film" }),
        folder: environment === null ? null : "/home/u/Dinkster/library/output",
        ...(environment === undefined ? {} : { environment }),
      };
      const { conn, requests } = submitHarness((url, init) => {
        if (init?.method === "POST") return jsonResponse(200, { project });
        if (init?.method === "PATCH")
          return jsonResponse(200, {
            project: { ...project, name: "Renamed", revision: 8 },
          });
        return jsonResponse(200, { items: [project], cursor: "p-next" });
      });
      const controller = new AbortController();
      expect(await conn.listProjects("p-before", controller.signal)).toEqual({
        items: [project],
        cursor: "p-next",
      });
      expect(requests[0]?.url).toBe(
        "http://test/api/projects?limit=100&cursor=p-before",
      );
      expect(requests[0]?.init?.signal?.aborted).toBe(false);
      controller.abort();
      expect(requests[0]?.init?.signal?.reason).toBe(controller.signal.reason);
      expect(await conn.registerProject("p-film", "Browser name")).toEqual(
        project,
      );
      expect(JSON.parse(requests[1]?.init?.body as string)).toEqual({
        id: "p-film",
        name: "Browser name",
      });
      expect(await conn.renameProject("p-film", "Renamed", 7)).toEqual({
        ...project,
        name: "Renamed",
        revision: 8,
      });
      expect(requests[2]?.url).toBe("http://test/api/projects/p-film");
      expect(JSON.parse(requests[2]?.init?.body as string)).toEqual({
        revision: 7,
        patch: { name: "Renamed" },
      });
      const { conn: stale } = submitHarness(() =>
        jsonResponse(409, {
          error: "stale",
          message: "Read the current revision first.",
        }),
      );
      await expect(stale.renameProject("p-film", "Other", 6)).rejects.toThrow(
        "Project changed elsewhere. Refresh before saving. Read the current revision first.",
      );
    },
  );

  it.each([
    { kind: "empty" },
    {
      kind: "workflow",
      name: "Film",
      content: '{ "nodes": [], "title": "Original bytes" }\n',
    },
    { kind: "project", project: "p-source" },
  ] as const)(
    "registers a project with its Files destination and starting contents (%j)",
    async (startWith) => {
      const project = {
        id: "p-film",
        name: "Film",
        created: "2026-11-18T12:34:56Z",
        revision: 1,
        deleted: false,
        filesFolder: "/work/film",
        folder: "/work/film/output",
      };
      const { conn, requests } = submitHarness(() =>
        jsonResponse(200, { project }),
      );
      const controller = new AbortController();
      expect(
        await conn.registerProject(
          "p-film",
          "Film",
          { filesFolder: "/work/film", startWith },
          controller.signal,
        ),
      ).toEqual(project);
      expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
        id: "p-film",
        name: "Film",
        filesFolder: "/work/film",
        startWith,
      });
      expect(requests[0]?.init?.signal).toBe(controller.signal);
    },
  );

  it("reads sanitized account choices and links or unlinks only the revision-selected local project", async () => {
    const accountId = "48bb018e-5b17-4e68-bd81-c6412c4bcd72";
    const issuer = "https://identity.example.test";
    const project = {
      id: "p-film",
      name: "Film",
      created: "2026-11-18T12:34:56Z",
      revision: 8,
      deleted: false,
    };
    const { conn, requests } = submitHarness((_url, init) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(init.body as string) as {
          accountProject: string | null;
        };
        return jsonResponse(200, {
          project: {
            ...project,
            accountProject:
              body.accountProject === null
                ? null
                : { issuer, id: accountId, privateField: "not-public" },
          },
        });
      }
      return jsonResponse(200, {
        issuer,
        privateField: "not-public",
        projects: [
          {
            id: accountId,
            displayName: "Film cloud",
            privateField: "not-public",
          },
          { id: "ffffffff-ffff-4fff-bfff-ffffffffffff", displayName: null },
        ],
      });
    });
    const controller = new AbortController();
    expect(await conn.api.identity.accountProjects(controller.signal)).toEqual({
      issuer,
      projects: [
        { id: accountId, displayName: "Film cloud" },
        { id: "ffffffff-ffff-4fff-bfff-ffffffffffff", displayName: null },
      ],
    });
    expect(requests[0]).toEqual({
      url: "http://test/api/account/projects",
      init: { method: "GET", cache: "no-store", signal: controller.signal },
    });
    expect(
      await conn.api.identity.linkAccountProject(
        "p-film",
        accountId,
        7,
        controller.signal,
      ),
    ).toEqual({ ...project, accountProject: { issuer, id: accountId } });
    expect(requests[1]?.url).toBe("http://test/api/account/projects/p-film");
    expect(requests[1]?.init).toEqual({
      method: "PUT",
      cache: "no-store",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: 7, accountProject: accountId }),
    });
    expect(
      await conn.api.identity.linkAccountProject("p-film", null, 8),
    ).toEqual({
      ...project,
      accountProject: null,
    });
    expect(JSON.parse(requests[2]?.init?.body as string)).toEqual({
      revision: 8,
      accountProject: null,
    });
    for (const [status, error] of [
      [409, "project-changed"],
      [403, "operator-required"],
      [503, "account-projects-unavailable"],
    ] as const) {
      const { conn: refused, requests: attempts } = submitHarness(() =>
        jsonResponse(status, { error }),
      );
      await expect(
        refused.api.identity.linkAccountProject("p-film", accountId, 7),
      ).rejects.toMatchObject({ status });
      expect(attempts).toHaveLength(1);
    }
    const { conn: wrongProject } = submitHarness(() =>
      jsonResponse(200, {
        project: { ...project, id: "other", accountProject: null },
      }),
    );
    await expect(
      wrongProject.api.identity.linkAccountProject("p-film", null, 8),
    ).rejects.toThrow("another project");
    for (const accountProject of [
      undefined,
      null,
      { issuer, id: "ffffffff-ffff-4fff-bfff-ffffffffffff" },
    ]) {
      const { conn: wrongLink } = submitHarness(() =>
        jsonResponse(200, { project: { ...project, accountProject } }),
      );
      await expect(
        wrongLink.api.identity.linkAccountProject("p-film", accountId, 7),
      ).rejects.toThrow("another account link");
    }
    const { conn: empty } = submitHarness(() =>
      jsonResponse(200, { issuer, projects: [] }),
    );
    expect(await empty.api.identity.accountProjects()).toEqual({
      issuer,
      projects: [],
    });
  });

  it.each([
    {},
    { issuer: "", projects: [] },
    { issuer: "https://identity.test", projects: null },
    {
      issuer: "https://identity.test",
      projects: [{ id: "not-a-uuid", displayName: "Film" }],
    },
    {
      issuer: "https://identity.test",
      projects: [
        { id: "48bb018e-5b17-4e68-bd81-c6412c4bcd72", displayName: 1 },
      ],
    },
  ])(
    "refuses malformed account choices rather than offering an invalid link",
    async (body) => {
      const { conn } = submitHarness(() => jsonResponse(200, body));
      await expect(conn.api.identity.accountProjects()).rejects.toThrow(
        "Malformed account project choices",
      );
    },
  );

  it.each([
    undefined,
    null,
    {
      issuer: "https://identity.test",
      id: "48bb018e-5b17-4e68-bd81-c6412c4bcd72",
    },
    {
      issuer: "https://identity.test",
      id: "48bb018e-5b17-4e68-bd81-c6412c4bcd72",
      displayName: "Remembered studio",
    },
  ])(
    "preserves explicit account links and older missing fields in project reads (%j)",
    async (accountProject) => {
      const project = {
        id: "p-film",
        name: "Film",
        created: "2026-11-18T12:34:56Z",
        revision: 7,
        deleted: false,
        ...(accountProject === undefined ? {} : { accountProject }),
      };
      const { conn } = submitHarness(() => jsonResponse(200, { project }));
      expect(await conn.getProject("p-film")).toEqual(project);
    },
  );

  it.each([
    [],
    "not-a-link",
    { issuer: "https://identity.test", id: "bad-id" },
    { issuer: "", id: "48bb018e-5b17-4e68-bd81-c6412c4bcd72" },
  ])(
    "rejects malformed saved account links instead of treating them as unlinked",
    async (accountProject) => {
      const { conn } = submitHarness(() =>
        jsonResponse(200, {
          project: {
            id: "p-film",
            name: "Film",
            created: "2026-11-18T12:34:56Z",
            revision: 7,
            deleted: false,
            accountProject,
          },
        }),
      );
      await expect(conn.getProject("p-film")).rejects.toThrow(
        "Malformed library project account link",
      );
    },
  );

  it.each([true, false])(
    "reads project needs without dropping unknown workflows and enables only the revision-reviewed project (engine %s)",
    async (engine) => {
      const project = {
        id: "p-film",
        name: "Film",
        created: "2026-11-18T12:34:56Z",
        revision: 7,
        deleted: false,
      };
      const needs = {
        packs: [
          { pack: "tools-a", version: "1.2.3" },
          { pack: "tools-b", version: null },
        ],
        ...(engine
          ? {
              installed: [
                { pack: "tools-a", version: "1.0.0" },
                { pack: "tools-c", version: null },
              ],
            }
          : {}),
        extra: ["extra-c"],
        unknown: [{ scope: "local", id: "unreadable" }],
        unreadable: [{ scope: "local", id: "unreadable" }],
        nodeNeeds: [
          { node: "missing.first", pack: null, status: "unknown", reasons: ["No installed provider."] },
          { node: "tools.node", pack: "tools-a", status: "incompatible", reasons: ["Review input mode."] },
        ],
      };
      const { conn, requests } = submitHarness((url, init) => {
        if (url.endsWith("/needs")) return jsonResponse(200, needs);
        return jsonResponse(200, {
          project: { ...project, revision: init?.method === "PATCH" ? 8 : 7 },
        });
      });
      const controller = new AbortController();
      expect(await conn.getProject("p-film", controller.signal)).toEqual(
        project,
      );
      expect(await conn.projectNeeds("p-film", controller.signal)).toEqual(
        needs,
      );
      expect(requests[1]?.url).toBe("http://test/api/projects/p-film/needs");
      expect(requests[1]?.init?.cache).toBe("no-store");
      expect(requests[1]?.init?.signal?.aborted).toBe(false);
      expect(
        await conn.setProjectExtraPacks(
          "p-film",
          ["extra-c", "tools-b"],
          7,
          controller.signal,
        ),
      ).toEqual({ ...project, revision: 8 });
      expect(requests[2]?.url).toBe("http://test/api/projects/p-film");
      expect(JSON.parse(requests[2]?.init?.body as string)).toEqual({
        revision: 7,
        patch: { packs: { extra: ["extra-c", "tools-b"] } },
      });
      controller.abort();
      expect(requests[0]?.init?.signal?.reason).toBe(controller.signal.reason);
      expect(requests[1]?.init?.signal?.reason).toBe(controller.signal.reason);
      const { conn: stale, requests: rejected } = submitHarness(() =>
        jsonResponse(409, { error: "stale" }),
      );
      await expect(
        stale.setProjectExtraPacks("p-film", ["tools-b"], 6),
      ).rejects.toThrow("changed elsewhere");
      expect(rejected).toHaveLength(1);
    },
  );

  it.each([
    {
      packs: [{ pack: "tools-a", version: 2 }],
      installed: [],
      extra: [],
      unknown: [],
    },
    { packs: [], installed: [], extra: [null], unknown: [] },
    { packs: [], installed: [], extra: [], unknown: [{ scope: "local" }] },
    { packs: [], installed: [], extra: [], unknown: [], unreadable: [{ scope: "local" }] },
    { packs: [], installed: [], extra: [], unknown: [], nodeNeeds: [
      { node: "missing", pack: "saved-hint", status: "unknown", reasons: [] },
    ] },
    { packs: [], installed: [], extra: [], unknown: [], nodeNeeds: [
      { node: "present", pack: "tools", status: ["available"], reasons: [] },
    ] },
    { packs: [], installed: [], extra: [], unknown: [], nodeNeeds: [
      { node: "same", pack: null, status: "unknown", reasons: [] },
      { node: "same", pack: "live", status: "available", reasons: [] },
    ] },
    { packs: [], installed: [], extra: [] },
    { packs: [], installed: null, extra: [], unknown: [] },
    {
      packs: [],
      installed: [{ pack: "tools-a", version: 2 }],
      extra: [],
      unknown: [],
    },
    {
      packs: [],
      installed: [
        { pack: "tools-a", version: null },
        { pack: "tools-a", version: "1.0" },
      ],
      extra: [],
      unknown: [],
    },
  ])(
    "rejects malformed needs rather than assuming the project needs nothing",
    async (needs) => {
      const { conn } = submitHarness(() => jsonResponse(200, needs));
      await expect(conn.projectNeeds("p-film")).rejects.toThrow(
        "Malformed project needs",
      );
    },
  );

  it("refuses deleted or mismatched project reads instead of supplying an enablement revision", async () => {
    const project = {
      id: "p-film",
      name: "Film",
      created: "2026-11-18T12:34:56Z",
      revision: 7,
      deleted: true,
    };
    const { conn } = submitHarness(() => jsonResponse(200, { project }));
    await expect(conn.getProject("p-film")).rejects.toThrow("unavailable");
    await expect(conn.getProject("p-other")).rejects.toThrow("another project");
    const { conn: missing } = submitHarness(() =>
      jsonResponse(200, { project: null }),
    );
    await expect(missing.getProject("p-film")).rejects.toMatchObject({
      status: 404,
      serverMessage: "Project is unavailable",
    });
  });

  it.each([
    {
      items: [
        {
          id: "p-film",
          name: "Film",
          created: "invalid",
          revision: 1,
          deleted: false,
        },
      ],
      cursor: null,
    },
    {
      items: [
        {
          id: "p-film",
          name: "Film",
          created: "2026-11-18T12:34:56Z",
          revision: 0,
          deleted: false,
        },
      ],
      cursor: null,
    },
    ...[
      { id: "another-environment", lastSnapshot: "3" },
      {
        id: "another-environment",
        lastSnapshot: null,
        lastRunAt: "2026-11-19T15:00:00Z",
      },
      { id: "another-environment", lastSnapshot: "3", lastRunAt: null },
      { id: "", lastSnapshot: null, lastRunAt: null },
      {
        id: "another-environment",
        lastSnapshot: "",
        lastRunAt: "2026-11-19T15:00:00Z",
      },
    ].map((environment) => ({
      items: [
        {
          id: "p-film",
          name: "Film",
          created: "2026-11-18T12:34:56Z",
          revision: 1,
          deleted: false,
          environment,
        },
      ],
      cursor: null,
    })),
    {
      items: [
        {
          id: "p-film",
          name: "Film",
          created: "2026-11-18T12:34:56Z",
          revision: 1,
          deleted: false,
          folder: "",
        },
      ],
      cursor: null,
    },
    { items: [], cursor: 2 },
  ])(
    "rejects malformed project pages instead of silently dropping projects",
    async (page) => {
      const { conn } = submitHarness(() => jsonResponse(200, page));
      await expect(conn.listProjects()).rejects.toThrow(
        "Malformed library project",
      );
    },
  );

  it("refuses a registration acknowledgment for another project", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(200, {
        project: {
          id: "p-other",
          name: "Other",
          created: "2026-11-18T12:34:56Z",
          revision: 1,
          deleted: false,
        },
      }),
    );
    await expect(conn.registerProject("p-film", "Film")).rejects.toThrow(
      "another project",
    );
  });

  it("listLibrary asks for the named project, not the connection's own", async () => {
    const { conn, requests } = submitHarness(
      () => jsonResponse(200, { records: [] }),
      "p-open",
    );
    await conn.listLibrary({
      scope: "local",
      label: "workflow",
      project: "p-film",
    });
    await conn.listLibrary({ scope: "local" });
    const queries = requests.map(
      (request) => new URL(request.url).searchParams,
    );
    expect(queries[0]!.get("project")).toBe("p-film");
    expect(queries[1]!.has("project")).toBe(false);
  });

  it("deleteProject retains files by default and sends only explicitly reviewed folder revisions", async () => {
    const { conn, requests } = submitHarness(() =>
      jsonResponse(200, { deleted: true }),
    );
    expect((await conn.deleteProject("p-film", 3)).deleted).toBe(true);
    expect(requests[0]!.init?.method).toBe("DELETE");
    expect(requests[0]!.url).toBe("http://test/api/projects/p-film");
    expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
      revision: 3,
    });
    await conn.deleteProject("p-film", 3, {
      folderRevision: 7,
      projectFoldersRevision: 2,
    });
    expect(JSON.parse(String(requests[1]!.init?.body))).toEqual({
      revision: 3,
      deleteFolders: true,
      folderRevision: 7,
      projectFoldersRevision: 2,
    });
    const { conn: kept } = submitHarness(() =>
      jsonResponse(200, { deleted: false }),
    );
    await expect(kept.deleteProject("p-film", 3)).rejects.toThrow(
      "did not delete",
    );
    const { conn: stale } = submitHarness(() =>
      jsonResponse(409, { error: "stale" }),
    );
    await expect(stale.deleteProject("p-film", 2)).rejects.toThrow(
      "changed elsewhere",
    );
  });

  it("listLibrary throws on a rejected cursor (restart from page one)", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(400, {
        error: "invalid",
        message: "Cursor does not match this query.",
      }),
    );
    await expect(
      conn.listLibrary({ scope: "local", cursor: "stale" }),
    ).rejects.toMatchObject({
      status: 400,
      code: "invalid",
      serverMessage: "Cursor does not match this query.",
    });
  });

  it("pages catalog templates with every filter and keeps only decoded descriptors", async () => {
    const template = { pack: "a.b", id: "starter", name: "Starter", digest: "sha256:a", tags: ["image"], assets: ["base"] };
    const { conn, requests } = submitHarness(() => jsonResponse(200, {
      templates: [template, { pack: "a.b", id: "invalid" }], cursor: "next+page",
    }));
    const page = await conn.api.catalog.templates({ q: "image tools", tag: "image", pack: "a.b", limit: 7, cursor: "prior/page" });
    expect(page).toEqual({ templates: [template], cursor: "next+page" });
    expect(Object.fromEntries(new URL(requests[0]!.url).searchParams)).toEqual({ q: "image tools", tag: "image", pack: "a.b", limit: "7", cursor: "prior/page" });
  });

  it("fetchTemplateBody mirrors the immutable blueprint path and validates native documents", async () => {
    const { conn, requests } = submitHarness(() =>
      jsonResponse(200, CHAIN_DOC),
    );
    const body = await conn.fetchTemplateBody("demo/pack", "starter one");
    expect(body?.graphs.g0?.nodes.n0?.type).toBe("std.math.add_ints");
    expect(requests[0]!.url).toBe(
      "http://test/api/packs/demo%2Fpack/templates/starter%20one",
    );
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(await missing.fetchTemplateBody("p", "t")).toBeUndefined();
  });

  it("CL1 fetchTemplateBody treats a 200 body that fails to load as a protocol error, not absence", async () => {
    const { conn } = submitHarness(() => jsonResponse(200, {}));
    await expect(conn.fetchTemplateBody("p", "t")).rejects.toThrow(
      "malformed response",
    );
  });

  it("keeps request details in the Log while presenting a plain reason", async () => {
    const details: string[] = [];
    const unsubscribe = subscribeRequestFailures((failure) =>
      details.push(failure.message),
    );
    try {
      for (const [status, body, expected] of [
        [503, {}, "The engine reported an error."],
        [
          500,
          { message: "The library is being repaired." },
          "The engine reported an error.",
        ],
        [401, {}, "You do not have access."],
        [403, {}, "You do not have access."],
        [404, {}, undefined],
        [499, {}, undefined],
        [599, {}, "The engine reported an error."],
      ] as const) {
        const { conn } = submitHarness(() => jsonResponse(status, body));
        for (const read of [
          () => conn.api.catalog.templates({}),
          () => conn.listDocs({}),
          () => conn.listHistory({ scope: "local" }),
        ]) {
          const error = await read().catch((failure: unknown) => failure);
          expect(requestFailureReason(error)).toBe(expected);
        }
      }
      for (const cause of [
        new TypeError("Failed to fetch"),
        new DOMException("Timed out", "TimeoutError"),
      ]) {
        const { conn } = submitHarness(() => {
          throw cause;
        });
        const error = await conn
          .listDocs({})
          .catch((failure: unknown) => failure);
        expect(requestFailureReason(error)).toBe("The engine did not answer.");
      }
      expect(details).toContain("GET /api/templates failed: 503");
      expect(details).toContain("GET /api/docs failed: 503");
      expect(details).toContain("GET /api/history failed: 503");
      expect(details).toContain("GET /api/docs failed: no answer");
      expect(
        requestFailureReason(new Error("GET /private failed: 503")),
      ).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

  it("listDocs decodes the frozen grouped-locale fixture and sends every paging filter", async () => {
    const fixture = structuredClone(docsPageFixture) as {
      docs: { locales: Record<string, { assets: Record<string, object> }> }[];
    };
    Object.assign(fixture.docs[1]!.locales.en!.assets["assets/addition.mp4"]!, {
      width: 640,
      height: 360,
    });
    const { conn, requests } = submitHarness((url) =>
      url.includes("/api/docs?") ? jsonResponse(200, fixture) : undefined,
    );
    const page = await conn.listDocs({
      q: "loops",
      kind: "guide",
      pack: "dinkster-nodes-foundation",
      id: "loops-and-subgraphs",
      limit: 2,
      cursor: "next",
    });
    expect(page.docs).toHaveLength(2);
    expect(page.cursor).toBe("<opaque-filter-bound-cursor>");
    expect(page.docs[0]).toMatchObject({
      kind: "guide",
      id: "loops-and-subgraphs",
      order: 20,
      tags: ["loops", "subgraphs"],
      guideKind: "tour",
      locales: {
        en: { title: "Loops and subgraphs" },
        zh: { title: "Loops and subgraphs (zh)" },
      },
    });
    expect(page.docs[1]).toMatchObject({
      kind: "node",
      id: "std.math.add_ints",
      defaultLocale: "en",
      locales: {
        en: {
          schemaVersion: 1,
          assets: {
            "assets/addition.mp4": {
              mediaType: "video/mp4",
              width: 640,
              height: 360,
            },
          },
        },
      },
    });
    const url = new URL(requests[0]!.url);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "loops",
      kind: "guide",
      pack: "dinkster-nodes-foundation",
      id: "loops-and-subgraphs",
      limit: "2",
      cursor: "next",
    });
  });

  it("bounds the docs page cache and retries failed bodies", async () => {
    const { conn, requests } = submitHarness(
      (url) =>
        new Response(url, {
          status: 200,
          headers: { "Content-Type": "text/markdown" },
        }),
    );
    for (let index = 0; index < 65; index += 1) {
      await conn.fetchDocsPage(
        "pack",
        `sha256:${String(index).padStart(64, "0")}`,
      );
    }
    expect(requests).toHaveLength(65);
    await conn.fetchDocsPage("pack", `sha256:${"0".repeat(64)}`);
    expect(requests).toHaveLength(66);

    let attempts = 0;
    const { conn: retrying } = submitHarness(() => {
      attempts += 1;
      return attempts === 1
        ? new Response(null, { status: 500 })
        : new Response("# recovered", {
            status: 200,
            headers: { "Content-Type": "text/markdown" },
          });
    });
    await expect(
      retrying.fetchDocsPage("pack", `sha256:${"f".repeat(64)}`),
    ).rejects.toThrow("failed: 500");
    await expect(
      retrying.fetchDocsPage("pack", `sha256:${"f".repeat(64)}`),
    ).resolves.toBe("# recovered");
    expect(attempts).toBe(2);
  });

  it("rejects malformed locale catalog transport and retries transient failures", async () => {
    const { conn: wrongType } = submitHarness(
      () =>
        new Response("{}", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
    );
    await expect(
      wrongType.fetchPackLocaleCatalog("pack", "sha256:text"),
    ).rejects.toThrow("expected application/json");
    const { conn: invalidUtf8 } = submitHarness(
      () =>
        new Response(new Uint8Array([0xc3, 0x28]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(
      invalidUtf8.fetchPackLocaleCatalog("pack", "sha256:utf8"),
    ).rejects.toThrow("malformed response");

    let attempts = 0;
    const { conn: retrying } = submitHarness(() => {
      attempts += 1;
      return attempts === 1
        ? new Response(null, { status: 503 })
        : jsonResponse(200, { searchTerms: { "demo.node": ["retry"] } });
    });
    await expect(
      retrying.fetchPackLocaleCatalog("pack", "sha256:retry"),
    ).rejects.toThrow("failed: 503");
    await expect(
      retrying.fetchPackLocaleCatalog("pack", "sha256:retry"),
    ).resolves.toEqual({
      searchTerms: { "demo.node": ["retry"] },
    });
    expect(attempts).toBe(2);
  });

  it("getLibraryRecord returns the record, undefined on the no-hint 404", async () => {
    const { conn, requests } = submitHarness((url) =>
      url.includes("/api/library/r1") ? jsonResponse(200, record) : undefined,
    );
    expect(await conn.getLibraryRecord("r1", "local")).toEqual(record);
    expect(requests[0]?.url).toBe("http://test/api/library/r1?scope=local");
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(await missing.getLibraryRecord("r1", "local")).toBeUndefined();
  });

  it("patchLibraryRecord returns the record on 200 and conflict on 409", async () => {
    const bumped = { ...record, revision: 2 };
    const { conn, requests } = submitHarness((url, init) =>
      url.endsWith("/api/library/r1") && init?.method === "PATCH"
        ? jsonResponse(200, bumped)
        : undefined,
    );
    const res = await conn.patchLibraryRecord("r1", {
      scope: "local",
      revision: 1,
      digest: DIGEST,
    });
    expect(res).toEqual({ ok: true, record: bumped });
    const body = JSON.parse(requests[0]!.init!.body as string) as Record<
      string,
      unknown
    >;
    expect(body["revision"]).toBe(1);

    const { conn: conflicted } = submitHarness(() =>
      jsonResponse(409, { error: "revision-stale" }),
    );
    expect(
      await conflicted.patchLibraryRecord("r1", {
        scope: "local",
        revision: 1,
      }),
    ).toEqual({
      ok: false,
      conflict: true,
    });
  });
});

describe("persistent history wire", () => {
  const DIGEST = "blake3:" + "b".repeat(64);
  const run = {
    runId: "run-1",
    jobRef: "run-1",
    scope: "local",
    clientId: "cid",
    jobId: "job-1",
    state: "completed",
    priority: 0,
    submittedAt: 1.0,
    finishedAt: 3.0,
    executed: 2,
    cached: 1,
    skipped: 0,
    startedAt: 1.5,
    sourceDocument: DIGEST,
  };

  it("decodes interrupted restart-sweep records and still drops unknown states", async () => {
    const interrupted = {
      ...run,
      runId: "run-interrupted",
      state: "interrupted",
      executed: 0,
      cached: 0,
      error: {
        kind: "interrupted",
        phase: "running",
        message:
          "the server exited while this job was running; it was not re-run - resubmit it to run it",
        fingerprint: "fp-1",
        extensionSnapshotDigest: "blake3:" + "c".repeat(64),
      },
    };
    const { conn } = submitHarness((url) =>
      url.includes("/api/history?")
        ? jsonResponse(200, {
            records: [
              interrupted,
              { ...run, runId: "unknown-state", state: "paused" },
            ],
          })
        : undefined,
    );
    const records = (await conn.listHistory({ scope: "local" })).records;
    expect(records).toEqual([interrupted]);
    expect(records[0]?.error?.["phase"]).toBe("running");
  });

  it("keeps a record's workflow name and rejects a record whose name is malformed", async () => {
    const named = { ...run, runId: "run-named", workflowName: "Portrait pass" };
    const { conn } = submitHarness(() =>
      jsonResponse(200, {
        records: [
          named,
          run,
          { ...run, runId: "run-empty-name", workflowName: "" },
          { ...run, runId: "run-number-name", workflowName: 42 },
          { ...run, runId: "run-null-name", workflowName: null },
        ],
      }),
    );
    expect((await conn.listHistory({ scope: "local" })).records).toEqual([
      named,
      run,
    ]);
  });

  it("keeps valid image/video thumbnails and omits malformed optional media without losing history", async () => {
    const image = {
      digest: DIGEST,
      name: "",
      size: 0,
      mediaType: "image/png",
      virtualPath: "",
    };
    const video = {
      ...image,
      digest: "blake3:" + "c".repeat(64),
      mediaType: "video/webm",
    };
    const thumbnails = [
      image,
      video,
      undefined,
      null,
      { ...image, digest: "https://foreign/image" },
      { ...image, size: -1 },
      { ...image, mediaType: "audio/wav" },
      { ...image, virtualPath: 42 },
    ];
    const { conn } = submitHarness(() =>
      jsonResponse(200, {
        records: thumbnails.map((thumbnail, index) => ({
          ...run,
          runId: `run-${index}`,
          thumbnail,
        })),
      }),
    );
    const records = (await conn.listHistory({ scope: "local" })).records;
    expect(records).toHaveLength(thumbnails.length);
    expect(records.map((record) => record.thumbnail)).toEqual([
      image,
      video,
      ...Array(6).fill(undefined),
    ]);
    expect(records.slice(2).every((record) => !("thumbnail" in record))).toBe(
      true,
    );
  });

  it("requires the engine to confirm workflow lineage on every history page", async () => {
    const req = { scope: "local", project: "project-a", workflowLineage: "workflow-a", limit: 2 };
    const { conn, requests } = submitHarness(() => jsonResponse(200, {
      project: req.project, workflowLineage: req.workflowLineage, records: [run], cursor: "next",
    }));
    expect(await conn.listHistory(req)).toEqual({ records: [run], cursor: "next" });
    expect(Object.fromEntries(new URL(requests[0]!.url).searchParams)).toEqual({
      scope: "local", project: "project-a", workflowLineage: "workflow-a", limit: "2",
    });
    for (const echoes of [{}, { project: "project-b", workflowLineage: "workflow-a" }, { project: "project-a", workflowLineage: "workflow-b" }]) {
      for (const records of [[], [run]]) {
        const { conn: unsupported } = submitHarness(() => jsonResponse(200, { ...echoes, records }));
        await expect(unsupported.listHistory({ ...req, cursor: "next" })).rejects.toThrow("scope was not confirmed");
      }
    }
  });

  it("listHistory throws on a rejected cursor (restart from page one)", async () => {
    const { conn } = submitHarness(() =>
      jsonResponse(400, { error: "cursor-query-mismatch" }),
    );
    await expect(
      conn.listHistory({ scope: "local", cursor: "stale" }),
    ).rejects.toThrow("400");
  });

  it("getHistoryRun returns the record, undefined on the no-hint 404", async () => {
    const { conn, requests } = submitHarness((url) =>
      url.includes("/api/history/run-1") ? jsonResponse(200, run) : undefined,
    );
    expect(await conn.getHistoryRun("run-1", "local")).toEqual(run);
    expect(requests[0]?.url).toBe("http://test/api/history/run-1?scope=local");
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(await missing.getHistoryRun("run-1", "local")).toBeUndefined();
  });

  it("inspects a stored job using its original client and global run identities", async () => {
    const history = {
      ...run,
      clientId: "another-browser",
      state: "completed" as const,
    };
    const job = {
      state: "completed",
      clientId: history.clientId,
      jobId: run.jobId,
      jobRef: run.runId,
      sourceDocument: run.sourceDocument,
      outputs: { image: { text: "result" } },
    };
    let response = job;
    const { conn, requests } = submitHarness(() => jsonResponse(200, response));
    expect((await conn.fetchHistoryJob(history))?.outputs).toEqual(job.outputs);
    expect(requests[0]?.url).toBe("http://test/api/jobs/by-ref/run-1");
    for (const mismatch of [
      { clientId: "other-client" },
      { jobId: "other-job" },
      { jobRef: "other-run" },
      { sourceDocument: "other-document" },
    ]) {
      response = { ...job, ...mismatch };
      await expect(conn.fetchHistoryJob(history)).rejects.toThrow(
        /identity|clientId/,
      );
    }
    response = job;
    await expect(conn.fetchJob(run.jobId)).rejects.toThrow("clientId mismatch");
    const { conn: missing } = submitHarness(() => jsonResponse(404, {}));
    expect(await missing.fetchHistoryJob(history)).toBeUndefined();
  });

  it("deleteHistoryRun: true on 204, false on 404, throws otherwise", async () => {
    const { conn, requests } = submitHarness((url, init) =>
      url.includes("/api/history/run-1") && init?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : undefined,
    );
    expect(await conn.deleteHistoryRun("run-1", "local")).toBe(true);
    expect(requests[0]?.url).toBe("http://test/api/history/run-1?scope=local");
    const { conn: gone } = submitHarness(() => jsonResponse(404, {}));
    expect(await gone.deleteHistoryRun("run-1", "local")).toBe(false);
    const { conn: broken } = submitHarness(() => jsonResponse(500, {}));
    await expect(broken.deleteHistoryRun("run-1", "local")).rejects.toThrow(
      "500",
    );
  });

  it("clearHistory DELETEs with the exact-filter vocabulary and returns the count", async () => {
    const { conn, requests } = submitHarness((url, init) =>
      url.includes("/api/history?") && init?.method === "DELETE"
        ? jsonResponse(200, { deleted: 7 })
        : undefined,
    );
    expect(
      await conn.clearHistory({ scope: "local", state: "failed", before: 9.5 }),
    ).toBe(7);
    const url = new URL(requests[0]!.url);
    expect(url.searchParams.get("scope")).toBe("local");
    expect(url.searchParams.get("state")).toBe("failed");
    expect(url.searchParams.get("before")).toBe("9.5");
    expect(url.searchParams.has("clientId")).toBe(false);
  });
});

describe("uuidv4 (default jobId factory)", () => {
  const V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("produces a v4 UUID WITHOUT crypto.randomUUID (plain-HTTP LAN/tailnet origins)", () => {
    // Insecure browsing contexts expose getRandomValues but not randomUUID;
    // the default jobId factory must not fail every submit there.
    const real = globalThis.crypto;
    const insecure = { getRandomValues: real.getRandomValues.bind(real) };
    vi.stubGlobal("crypto", insecure);
    try {
      const a = uuidv4();
      const b = uuidv4();
      expect(a).toMatch(V4);
      expect(b).toMatch(V4);
      expect(a).not.toBe(b);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("memory telemetry transport", () => {
  it("uses the detail query only on request and emits pushed memory_status outside normalized execution events", async () => {
    const urls: string[] = [];
    let held = false;
    let heldSignal: AbortSignal | null | undefined;
    let socket!: WebSocketLike;
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "client",
      fetchFn: async (url, init) => {
        urls.push(String(url));
        if (held) {
          heldSignal = init?.signal;
          return new Promise<Response>(() => {});
        }
        return jsonResponse(200, {
          devices: {},
          queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false },
          memoryGovernor: null,
          leases: null,
        });
      },
      webSocketFactory: () =>
        (socket = {
          binaryType: "",
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: () => {},
          close: () => {},
        }),
    });
    await connection.api.memory.status();
    await connection.api.memory.status(true);
    expect(urls).toEqual([
      "http://test/memory/status",
      "http://test/memory/status?details=1",
    ]);
    vi.useFakeTimers();
    try {
      held = true;
      const pending = Array.from({ length: 20 }, () =>
        connection.api.memory.status().catch((error: unknown) => error),
      );
      expect(urls).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(heldSignal?.aborted).toBe(true);
      for (const result of await Promise.all(pending))
        expect(result).toMatchObject({ name: "TimeoutError" });
      held = false;
      await expect(connection.api.memory.status()).resolves.toMatchObject({
        queue: { queued: 0 },
      });
      expect(urls).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
    const memory = vi.fn();
    const events = vi.fn();
    connection.onMemoryStatus(memory);
    connection.onEvent(events);
    connection.connect();
    socket.onopen?.({});
    socket.onmessage?.({
      data: JSON.stringify({
        type: "memory_status",
        devices: {},
        queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false },
        memoryGovernor: null,
        leases: null,
      }),
    });
    expect(memory).toHaveBeenCalledOnce();
    expect(events).not.toHaveBeenCalled();
    socket.onmessage?.({ data: JSON.stringify({ type: "memory_status" }) });
    expect(memory).toHaveBeenCalledOnce();
  });

  it("sends declared routes and surfaces the engine's error code and message", async () => {
    const requests: { url: string; method?: string; body?: unknown }[] = [];
    const connection = new DinksterConnection({
      id: C0,
      baseUrl: "http://test",
      clientId: "client",
      fetchFn: async (url, init) => {
        requests.push({
          url: String(url),
          ...(init?.method === undefined ? {} : { method: init.method }),
          ...(typeof init?.body === "string"
            ? { body: JSON.parse(init.body) }
            : {}),
        });
        return String(url).endsWith("/memory/reset-peak")
          ? jsonResponse(404, {
              error: "unknown-device",
              message: "Device is not reported",
            })
          : jsonResponse(200, {
              device: "ram",
              requestedBytes: 5,
              freedBytes: 3,
            });
      },
    });
    await expect(
      connection.api.memory.trim("ram", "models", "m1"),
    ).resolves.toEqual({
      requestedBytes: 5,
      freedBytes: 3,
    });
    const failure = await connection.api.memory
      .resetPeak("vram:cuda:9")
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "RequestFailure",
      status: 404,
      code: "unknown-device",
      serverMessage: "Device is not reported",
    });
    expect(requests).toEqual([
      {
        url: "http://test/cache/trim",
        method: "POST",
        body: { device: "ram", consumers: ["models"], items: ["m1"] },
      },
      {
        url: "http://test/memory/reset-peak",
        method: "POST",
        body: { device: "vram:cuda:9" },
      },
    ]);
  });
});
