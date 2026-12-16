import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import {
  createSignal,
  DINKSTER_SCHEMA_WIRE_VERSION,
  type SharedSessionStatus,
  type Signal,
} from "@dinkster/core";
import { buildDinksterRegistry } from "@dinkster/client";
import type { ConnectionStatus } from "@dinkster/client";
import { App } from "../src/App.js";
import { AppState, type CollabTabState } from "../src/app-state.js";

vi.mock("../src/CanvasHost.js", async (original) => ({
  ...(await original<typeof import("../src/CanvasHost.js")>()),
  CanvasHost: () => <div data-testid="canvas-stub" />,
}));

let dispose: (() => void) | undefined;
let app: AppState;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  app.dispose();
  delete window.dinksterDesktop;
  document.body.replaceChildren();
  localStorage.clear();
  delete window.dinksterDesktop;
  vi.restoreAllMocks();
});

it("keeps the workflow import menu usable across same-backend project refreshes but clears it for another backend", async () => {
  app = new AppState();
  const backend = app.backends.get()[0]!;
  const next = app.addBackend(
    "http://next.test:9000",
    "Next workstation",
    false,
    "dinkster",
  )!;
  const projects = {
    items: [
      {
        id: "other",
        name: "Other studio",
        created: "2026-01-01",
        revision: 1,
        deleted: false,
      },
    ],
    cursor: null,
  };
  for (const owner of [backend, next]) {
    vi.spyOn(owner.connection, "listLibrary").mockResolvedValue({
      records: [],
    });
    vi.spyOn(owner.connection, "listMounts").mockResolvedValue([]);
    vi.spyOn(owner.connection, "fetchMountSettings").mockResolvedValue({
      mounts: [],
      mountChangesAllowed: false,
    });
    owner.registry.set(
      buildDinksterRegistry(owner.id, {
        schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
        dinkster: {
          version: "1.0.0",
          schemaWire: DINKSTER_SCHEMA_WIRE_VERSION,
        },
        nodes: {},
      }),
    );
    vi.spyOn(owner.connection, "fetchSchemas").mockResolvedValue(
      owner.registry.get()!,
    );
    (owner.connection.status as Signal<ConnectionStatus>).set("connected");
  }
  const list = vi
    .spyOn(backend.connection, "listProjects")
    .mockResolvedValue(projects);
  let finishNext!: (value: typeof projects) => void;
  vi.spyOn(next.connection, "listProjects").mockImplementation(
    () =>
      new Promise((resolve) => {
        finishNext = resolve;
      }),
  );
  await vi.waitFor(() =>
    expect(backend.schemaState.get().status).toBe("ready"),
  );
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <App app={app} />, host);
  host
    .querySelector<HTMLButtonElement>('[data-testid="library-toggle"]')!
    .click();
  const library = () =>
    document.querySelector('[data-testid="library-overlay"]')!;
  library()
    .querySelector<HTMLInputElement>(
      '[data-testid="library-source-tabs"] input[value="workflows"]',
    )!
    .click();
  const options = () =>
    library().querySelector<HTMLButtonElement>('button[aria-label="Options"]');
  await vi.waitFor(() => expect(options()).not.toBeNull());
  options()!.click();
  const action = () =>
    [
      ...library().querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent === "Add from another project");
  await vi.waitFor(() => expect(action()).toBeDefined());
  let finish!: (value: typeof projects) => void;
  let started!: () => void;
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  list.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
        started();
      }),
  );
  backend.supervisor.set({ protocol: 1, state: "ready", detail: "Refreshed" });
  expect(options()?.getAttribute("aria-expanded")).toBe("true");
  expect(action()?.disabled).toBe(false);
  backend.connection.ingest({ type: "library_changed", kinds: ["project"] });
  await pending;
  expect(options()?.getAttribute("aria-expanded")).toBe("true");
  expect(action()?.disabled).toBe(false);
  finish(projects);
  await vi.waitFor(() =>
    expect(options()?.getAttribute("aria-expanded")).toBe("true"),
  );
  action()!.click();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-testid="project-import"]'),
    ).not.toBeNull(),
  );
  app.modalPanel.set("");
  app.setTabTarget(app.activeTab()!.id, next.id);
  await vi.waitFor(() => {
    expect(finishNext).toBeDefined();
    expect(options()).toBeNull();
  });
  finishNext({ items: [], cursor: null });
  await vi.waitFor(() => expect(options()).toBeNull());
});

it("retains the loaded Library page and the Assets models search through dock resize and supervisor updates", async () => {
  app = new AppState();
  const backend = app.backends.get()[0]!;
  vi.spyOn(backend.connection, "listMounts").mockResolvedValue([]);
  vi.spyOn(backend.connection, "fetchMountSettings").mockResolvedValue({
    mounts: [],
    mountChangesAllowed: false,
  });
  const ids = Array.from(
    { length: 25 },
    (_, index) => `pack-${String(index + 1).padStart(2, "0")}`,
  );
  backend.registry.set(
    buildDinksterRegistry(backend.id, {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      dinkster: { version: "1.0.0", schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      packs: Object.fromEntries(ids.map((id) => [id, { displayName: id }])),
      nodes: Object.fromEntries(
        ids.map((id) => [
          id,
          { displayName: id, pack: id, signature: id, body: [] },
        ]),
      ),
    }),
  );
  vi.spyOn(backend.connection, "fetchSchemas").mockResolvedValue(
    backend.registry.get()!,
  );
  (backend.connection.status as Signal<ConnectionStatus>).set("connected");
  await vi.waitFor(() =>
    expect(backend.schemaState.get().status).toBe("ready"),
  );
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <App app={app} />, host);
  host
    .querySelector<HTMLButtonElement>('[data-testid="library-toggle"]')!
    .click();
  const library = () =>
    document.querySelector('[data-testid="library-overlay"]')!;
  library()
    .querySelector<HTMLInputElement>(
      '[data-testid="library-source-tabs"] input[value="packs"]',
    )!
    .click();
  await vi.waitFor(() =>
    expect(
      library().querySelectorAll('[data-testid="collection-entry"]'),
    ).toHaveLength(25),
  );
  library().querySelector<HTMLElement>('[data-entry="pack-25"]')!.click();
  expect(
    library().querySelector('[data-testid="library-detail-rail"]')?.textContent,
  ).toContain("pack-25");

  app.shell.previewSize("left", 559);
  app.shell.commitSize("left");
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(
    library().querySelectorAll('[data-testid="collection-entry"]'),
  ).toHaveLength(25);
  expect(
    library()
      .querySelector('[data-entry="pack-25"]')
      ?.getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    library().querySelector('[data-testid="library-detail-rail"]')?.textContent,
  ).toContain("pack-25");

  if (backend.protocol !== "dinkster")
    throw new Error("Expected native backend");
  const location = {
    id: "models",
    path: "/models",
    mode: "read" as const,
    visibility: "always-on" as const,
  };
  vi.spyOn(backend.connection, "fetchModelSettings").mockResolvedValue({
    settings: { version: 1, downloadLocation: null, locations: [location] },
    locations: [
      { ...location, mounts: ["models"], enabled: true, active: true },
    ],
    revision: "one",
    project: "default",
    changesAllowed: true,
    restartRequired: false,
    pendingRemovals: [],
  });
  vi.mocked(backend.connection.listMounts).mockResolvedValue([
    { id: "models", mode: "read", state: "ready" },
  ]);
  vi.spyOn(backend.connection, "listMountEntries").mockResolvedValue({
    entries: [
      {
        name: "landscape.safetensors",
        virtualPath: "mounts/models/landscape.safetensors",
        digest: `blake3:${"a".repeat(64)}`,
        size: 1024,
        mediaType: "application/x-safetensors",
        kind: "model/lora",
      },
    ],
  });
  host
    .querySelector<HTMLButtonElement>('[data-testid="assets-toggle"]')!
    .click();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-testid="asset-kind"][data-kind="models"]'),
    ).not.toBeNull(),
  );
  document
    .querySelector<HTMLElement>(
      '[data-testid="asset-kind"][data-kind="models"]',
    )!
    .click();
  const assetModels = () =>
    document.querySelector('[data-testid="asset-models"]')!;
  await vi.waitFor(() =>
    expect(
      assetModels().querySelector(".dinkster-model-name")?.textContent,
    ).toBe("landscape.safetensors"),
  );
  const search = assetModels().querySelector<HTMLInputElement>(
    '[placeholder="Search models"]',
  )!;
  search.value = "landscape";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  const model =
    assetModels().querySelector<HTMLButtonElement>(".dinkster-row-main")!;
  model.focus();
  for (let snapshot = 0; snapshot < 3; snapshot++) {
    backend.supervisor.set({
      protocol: 1,
      state: "ready",
      detail: `Observed ${snapshot}`,
    });
    expect(
      assetModels().querySelector<HTMLInputElement>(
        '[placeholder="Search models"]',
      )?.value,
    ).toBe("landscape");
    expect(document.activeElement).toBe(model);
  }
});

it("replaces Assets backend ownership and rejects pending old file locations when the tab target changes", async () => {
  app = new AppState();
  const old = app.backends.get()[0]!;
  const next = app.addBackend(
    "http://next.test:9000",
    "Next workstation",
    false,
    "dinkster",
  )!;
  if (old.protocol !== "dinkster" || next.protocol !== "dinkster")
    throw new Error("native backends required");
  const ref = (letter: string, name: string) => ({
    digest: `blake3:${letter.repeat(64)}`,
    name,
    size: 7,
    mediaType: "application/octet-stream",
    virtualPath: `mounts/output/${name}`,
  });
  const first = ref("a", "old.bin");
  const delayed = ref("b", "delayed.bin");
  const current = ref("c", "current.bin");
  let resolveOld!: (paths: { storage: "vault"; path: string }[]) => void;
  const pending = new Promise<{ storage: "vault"; path: string }[]>(
    (resolve) => {
      resolveOld = resolve;
    },
  );
  for (const [backend, assets] of [
    [old, [first, delayed]],
    [next, [current]],
  ] as const) {
    vi.spyOn(backend.connection, "fetchSchemas").mockResolvedValue({
      connection: backend.id,
      hash: "assets-test",
      schemas: new Map(),
      diagnostics: [],
      resolve: () => undefined,
    });
    (backend.connection.status as Signal<ConnectionStatus>).set("connected");
    const mounts = [
      { id: "output", mode: "readwrite" as const, state: "ready" as const },
    ];
    vi.spyOn(backend.connection, "listMounts").mockResolvedValue(mounts);
    vi.spyOn(backend.connection, "fetchMountSettings").mockResolvedValue({
      mounts,
      outputMount: "output",
      mountChangesAllowed: false,
    });
    vi.spyOn(backend.connection, "listMountEntries").mockResolvedValue({
      entries: [...assets],
    });
  }
  vi.spyOn(old.connection, "fetchAssetLocationDetails").mockImplementation(
    (digest) =>
      digest === delayed.digest
        ? pending
        : Promise.resolve([{ storage: "vault", path: "/old/output/old.bin" }]),
  );
  vi.spyOn(next.connection, "fetchAssetLocationDetails").mockResolvedValue([
    { storage: "vault", path: "/next/output/current.bin" },
  ]);
  const revealFile = vi.fn().mockResolvedValue(undefined);
  const copy = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  const host = document.createElement("div");
  document.body.append(host);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(20, 20, 100, 24),
  ] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 20, 100, 24),
  );
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    600,
  );
  window.dinksterDesktop = {
    fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: true }),
    chooseDirectory: async () => undefined,
    resolveDroppedFile: async () => ({
      status: "refused",
      reason: "not-resolvable",
    }),
    revealFile,
  };
  dispose = render(() => <App app={app} />, host);
  expect(
    host.querySelector('[data-testid="desktop-management-button"]'),
  ).toBeNull();
  host
    .querySelector<HTMLButtonElement>('[data-testid="assets-toggle"]')!
    .click();
  const select = (name: string) =>
    [
      ...host.querySelectorAll<HTMLElement>('[data-testid="collection-entry"]'),
    ].find((row) => row.textContent?.includes(name))!;
  await vi.waitFor(() => expect(select(first.name)).toBeDefined());
  select(first.name).click();
  const locationPath = () =>
    host.querySelector<HTMLButtonElement>(
      ".asset-file-location-path .dinkster-path-field > button",
    );
  const copyLocation = async () => {
    host.querySelector<HTMLDetailsElement>(
      '[data-testid="asset-rail-details"] details',
    )!.open = true;
    locationPath()!.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[role="dialog"][data-path] button'),
      ).not.toBeNull(),
    );
    document
      .querySelector<HTMLButtonElement>('[role="dialog"][data-path] button')!
      .click();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  };
  await vi.waitFor(() => expect(locationPath()).not.toBeNull());
  await copyLocation();
  await vi.waitFor(() =>
    expect(copy).toHaveBeenLastCalledWith("/old/output/old.bin"),
  );
  select(delayed.name).click();
  await vi.waitFor(() =>
    expect(old.connection.fetchAssetLocationDetails).toHaveBeenCalledWith(
      delayed.digest,
    ),
  );

  app.setTabTarget(app.activeTab()!.id, next.id);

  await vi.waitFor(() => expect(select(current.name)).toBeDefined());
  expect(select(first.name)).toBeUndefined();
  expect(host.querySelector('[data-testid="asset-file-location"]')).toBeNull();
  select(current.name).click();
  await vi.waitFor(() => expect(locationPath()).not.toBeNull());
  resolveOld([{ storage: "vault", path: "/old/output/delayed.bin" }]);
  await pending;
  await Promise.resolve();
  const locations = host.querySelector('[data-testid="asset-file-location"]')!;
  expect(locations.textContent).not.toContain("/old/");
  expect(
    host.querySelector('[data-testid="asset-rail-details"]')!.textContent,
  ).not.toContain("/old/");
  await copyLocation();
  await vi.waitFor(() =>
    expect(copy).toHaveBeenLastCalledWith("/next/output/current.bin"),
  );
  [...locations.querySelectorAll("button")]
    .find((button) => button.textContent === "Show in folder")!
    .click();
  await vi.waitFor(() =>
    expect(revealFile).toHaveBeenCalledWith(
      "http://next.test:9000/",
      { digest: current.digest, scope: "local", project: "default" },
      { storage: "vault" },
    ),
  );
  expect(revealFile).toHaveBeenCalledTimes(1);
});

it("opens Resources for the status backend before mount and on repeated backend jumps", async () => {
  app = new AppState();
  const local = app.backends.get()[0]!;
  const remote = app.addBackend(
    "http://resources-focus.test",
    "Remote workstation",
    false,
    "dinkster",
  )!;
  for (const backend of [local, remote]) {
    vi.spyOn(backend.connection, "fetchSchemas").mockResolvedValue({
      connection: backend.id,
      hash: "focus-test",
      schemas: new Map(),
      diagnostics: [],
      resolve: () => undefined,
    });
    vi.spyOn(backend.connection.api.models, "downloads").mockResolvedValue({
      instance: "focus-test",
      jobs: [],
    });
    vi.spyOn(backend.connection, "fetchMountSettings").mockRejectedValue(
      new Error("Unavailable in fixture"),
    );
    vi.spyOn(backend.connection.api.memory, "status").mockResolvedValue({
      devices: {},
      queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false },
      leases: [],
      memoryGovernor: {
        "vram:cuda:0": {
          budgetBytes: null,
          reservedBytes: 0,
          consumerFootprintBytes: 0,
          availableBytes: null,
          consumers: {},
          measured: { totalBytes: 12e9, freeBytes: 5e9 },
        },
      },
    });
    (backend.connection.status as Signal<ConnectionStatus>).set("connected");
  }
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <App app={app} />, host);
  const jump = () =>
    host.querySelector<HTMLButtonElement>('[data-testid="status-memory"]')!;
  await vi.waitFor(() => expect(jump()).not.toBeNull());
  expect(host.querySelector('[data-testid="resources-panel"]')).toBeNull();
  jump().click();
  const toggle = (id: string) =>
    host.querySelector<HTMLButtonElement>(
      `[data-testid="resources-panel"] [data-backend="${id}"] > .dinkster-resource-backend-toggle button`,
    )!;
  await vi.waitFor(() =>
    expect(toggle(local.id)?.getAttribute("aria-expanded")).toBe("true"),
  );
  toggle(local.id).click();
  expect(toggle(local.id).getAttribute("aria-expanded")).toBe("false");
  app.setTabTarget(app.activeTab()!.id, remote.id);
  await vi.waitFor(() =>
    expect(jump()?.getAttribute("aria-label")).toContain("Resources"),
  );
  jump().click();
  await vi.waitFor(() =>
    expect(toggle(remote.id).getAttribute("aria-expanded")).toBe("true"),
  );
  expect(toggle(local.id).getAttribute("aria-expanded")).toBe("false");
  toggle(remote.id).click();
  expect(toggle(remote.id).getAttribute("aria-expanded")).toBe("false");
  jump().click();
  await vi.waitFor(() =>
    expect(toggle(remote.id).getAttribute("aria-expanded")).toBe("true"),
  );
  expect(toggle(local.id).getAttribute("aria-expanded")).toBe("false");
});

it("does not expose obsolete environment management when an older Desktop host supplies it", () => {
  app = new AppState();
  const host = document.createElement("div");
  document.body.append(host);
  const bridge = {
    locale: async () => "en",
    info: vi.fn(),
    exportSnapshot: vi.fn(),
    importSnapshot: vi.fn(),
    takeDeepLinks: async () => [],
    onWindowLayout: () => () => undefined,
    onDeepLinkPending: () => () => undefined,
  };
  window.dinksterDesktop = bridge as unknown as NonNullable<
    Window["dinksterDesktop"]
  >;
  dispose = render(() => <App app={app} />, host);

  expect(
    host.querySelector('[data-testid="desktop-management-button"]'),
  ).toBeNull();
  app.modalPanel.set("desktop-management");
  expect(host.querySelector('[data-modal="desktop-management"]')).toBeNull();
});

it.each(["Linux x86_64", "MacIntel"])(
  "creates documents with Alt shortcuts and shared menu hints on %s",
  async (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    app = new AppState();
    const backend = app.backends.get()[0]!;
    vi.spyOn(backend.connection, "listLibrary").mockResolvedValue({
      records: [],
    });
    backend.templatesEnabled.set(true);
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => <App app={app} />, host);
    const modifiers = { ctrlKey: true };
    const count = app.tabs.get().length;
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "!",
        code: "Digit1",
        shiftKey: true,
        ...modifiers,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "@",
        code: "Digit2",
        shiftKey: true,
        ...modifiers,
      }),
    );
    expect(app.tabs.get()).toHaveLength(count);
    expect(host.querySelector('[data-testid="templates-page"]')).toBeNull();
    const blankKey = new KeyboardEvent("keydown", {
      key: platform === "MacIntel" ? "Dead" : "n",
      code: "KeyN",
      altKey: true,
      cancelable: true,
    });
    window.dispatchEvent(blankKey);
    expect(blankKey.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(app.tabs.get()).toHaveLength(count + 1));
    const templateKey = new KeyboardEvent("keydown", {
      key: platform === "MacIntel" ? "\u2020" : "t",
      code: "KeyT",
      altKey: true,
      cancelable: true,
    });
    window.dispatchEvent(templateKey);
    expect(templateKey.defaultPrevented).toBe(true);
    await vi.waitFor(() =>
      expect(
        host.querySelector('[data-testid="templates-page"]'),
      ).not.toBeNull(),
    );
    host
      .querySelector<HTMLButtonElement>('[data-testid="new-tab"] button')!
      .click();
    await vi.waitFor(() =>
      expect(host.querySelectorAll('[role="menuitem"]')).toHaveLength(2),
    );
    expect(
      [...host.querySelectorAll('[role="menuitem"] kbd')].map(
        (key) => key.textContent,
      ),
    ).toEqual(["Alt+N", "Alt+T"]);
    app.keybindings.set("workflow.new", "Alt+Shift+N");
    await vi.waitFor(() =>
      expect(
        [...host.querySelectorAll('[role="menuitem"] kbd')].map(
          (key) => key.textContent,
        ),
      ).toEqual(["Alt+Shift+N", "Alt+T"]),
    );
  },
);

it("does not register disabled template surfaces and withdraws enabled surfaces", async () => {
  app = new AppState();
  const backend = app.backends.get()[0]!;
  vi.spyOn(backend.connection, "listLibrary").mockResolvedValue({
    records: [],
  });
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <App app={app} />, host);

  const expectDisabled = () => {
    expect(app.commands.get("workflow.openTemplateGallery")).toBeUndefined();
    expect(
      app.keybindings.combo("workflow.openTemplateGallery"),
    ).toBeUndefined();
    expect(
      app.settings
        .list()
        .some((setting) => setting.id === "templates.registryUrl"),
    ).toBe(false);
    expect(
      host.querySelector('[data-testid="template-empty-canvas"]'),
    ).toBeNull();
    expect(host.querySelector('[data-testid="templates-page"]')).toBeNull();
    expect(app.pages.tabs().some((tab) => tab.id === "page:templates")).toBe(
      false,
    );
  };
  expectDisabled();
  host
    .querySelector<HTMLButtonElement>('[data-testid="new-tab"] button')!
    .click();
  await vi.waitFor(() =>
    expect(
      [...host.querySelectorAll(".dinkster-menu-item-label")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["Blank workflow"]),
  );
  const initialCount = app.tabs.get().length;
  host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
  await vi.waitFor(() => expect(app.tabs.get()).toHaveLength(initialCount + 1));
  backend.templatesEnabled.set(true);
  expect(app.commands.get("workflow.openTemplateGallery")).toBeDefined();
  expect(
    app.settings
      .list()
      .some((setting) => setting.id === "templates.registryUrl"),
  ).toBe(true);
  const count = app.tabs.get().length;
  await vi.waitFor(() =>
    expect(
      host.querySelector('[data-testid="template-empty-canvas"]')?.textContent,
    ).toBe("Double-click to add a nodeor start from a template"),
  );
  host
    .querySelector<HTMLButtonElement>('[data-testid="new-tab"] button')!
    .click();
  expect(app.tabs.get()).toHaveLength(count);
  await vi.waitFor(() =>
    expect(
      [...host.querySelectorAll(".dinkster-menu-item-label")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["Blank workflow", "From a template"]),
  );
  [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(
      (row) =>
        row.querySelector(".dinkster-menu-item-label")?.textContent ===
        "Blank workflow",
    )!
    .click();
  await vi.waitFor(() => expect(app.tabs.get()).toHaveLength(count + 1));
  expect(host.querySelector('[role="menuitem"]')).toBeNull();
  host
    .querySelector<HTMLButtonElement>('[data-testid="new-tab"] button')!
    .click();
  [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(
      (row) =>
        row.querySelector(".dinkster-menu-item-label")?.textContent ===
        "From a template",
    )!
    .click();
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="templates-page"]')).not.toBeNull(),
  );
  const templateTab = app.pages
    .tabs()
    .find((tab) => tab.id === "page:templates")!;
  app.commands.get("workflow.openTemplateGallery")!.run();
  expect(
    app.pages.tabs().filter((tab) => tab.id === templateTab.id),
  ).toHaveLength(1);
  expect(
    host.querySelector('[data-testid="template-empty-canvas"]'),
  ).toBeNull();
  app.pages.close(templateTab.id);
  host
    .querySelector<HTMLButtonElement>(
      '[data-testid="template-empty-canvas"] button',
    )!
    .click();
  expect(app.pages.tabs().some((tab) => tab.id === "page:templates")).toBe(
    true,
  );
  app.pages.close("page:templates");
  backend.registry.set({
    connection: backend.id,
    schemas: new Map(),
    diagnostics: [],
    hash: "templates-test",
    resolve: () => undefined,
  });
  const tab = app.activeTab()!;
  expect(
    (
      await app.dispatchTo(tab, {
        command: "node.add",
        params: {
          graphId: tab.store.doc.root,
          type: "TestNode",
          position: { x: 12, y: 34 },
        },
      })
    ).ok,
  ).toBe(true);
  await vi.waitFor(() =>
    expect(
      host.querySelector('[data-testid="template-empty-canvas"]'),
    ).toBeNull(),
  );
  expect(tab.store.undo()).toBe(true);
  await vi.waitFor(() =>
    expect(
      host.querySelector('[data-testid="template-empty-canvas"]'),
    ).not.toBeNull(),
  );
  backend.templatesEnabled.set(false);
  await vi.waitFor(expectDisabled);
});

it("keeps the project name from the stopped first frame until the engine is ready", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response('{"mounts":[]}', {
        headers: { "Content-Type": "application/json" },
      }),
  );
  app = new AppState();
  const active = app.backends.get()[0]!;
  const host = document.createElement("div");
  document.body.append(host);
  active.supervisor.set({
    protocol: 1,
    state: "stopped",
    role: "home",
    installations: 1,
  });
  dispose = render(
    () => <App app={app} initialProjectName="Bookshop diorama" />,
    host,
  );
  expect(host.querySelector('[data-testid="learn-toggle"]')).toBeNull();
  expect(host.querySelector('[data-testid="projects-button"]')).toBeNull();
  expect(host.textContent).toContain("Bookshop diorama");
  expect(host.querySelector('[data-testid="engine-banner"]')).toBeNull();
  expect(host.querySelector('[data-testid="engine-start"]')).not.toBeNull();
  active.supervisor.set({
    protocol: 1,
    state: "starting",
    progress: { done: 2, total: 5 },
  });
  expect(
    host.querySelector('[data-testid="engine-run-control"]')?.textContent,
  ).toContain("Starting...40%");
  active.supervisor.set({ protocol: 1, state: "ready" });
  expect(host.querySelector('[data-testid="engine-start"]')).toBeNull();
  expect(host.querySelector('[data-testid="queue-button"]')).toBeNull();
  active.schemaState.set({ status: "ready" });
  expect(
    host.querySelector('[data-testid="engine-run-control"]')?.textContent,
  ).not.toContain("Starting");
  expect(host.querySelector('[data-testid="queue-button"]')).not.toBeNull();
  expect(host.textContent).toContain("Bookshop diorama");
});

it("renders backend targeting, review state and live shared-session tooltip hints", async () => {
  app = new AppState();
  const remote = app.addBackend(
    "http://rendered.test:9000",
    "Rendered backend",
    false,
    "dinkster",
  )!;
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <App app={app} />, host);
  const target = host.querySelector<HTMLButtonElement>(
    '[data-testid="tab-target"]',
  )!;
  expect(target.tagName).toBe("BUTTON");
  expect(target.getAttribute("role")).toBe("combobox");
  expect(target.getAttribute("aria-label")).toBe("Machine this tab queues to");
  expect(target.getAttribute("data-tooltip-label")).toBe(
    "Machine this tab queues to",
  );
  expect(target.hasAttribute("title")).toBe(false);
  target.click();
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((item) => item.textContent === "Rendered backend")!;
  expect(option).toBeDefined();
  option.click();
  expect(app.tabTargets.get().get(app.activeTab()!.id)).toBe(remote.id);

  expect(
    host.querySelector('[data-testid="review-upgrades-toggle"]'),
  ).toBeNull();
  app.openSettings({
    category: "automaticFixes",
    id: "execution.reviewUpgrades",
  });
  const review = host.querySelector<HTMLButtonElement>(
    "#setting-execution\\.reviewUpgrades",
  )!;
  expect(review).not.toBeNull();
  expect(review.textContent).toContain("Apply");
  review.click();
  [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((option) => option.textContent === "Ask me")!
    .click();
  expect(app.settings.get("execution.reviewUpgrades")).toBe(true);
  expect(review.textContent).toContain("Ask me");
  review.click();
  [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((option) => option.textContent === "Apply")!
    .click();
  expect(app.settings.get("execution.reviewUpgrades")).toBe(false);
  app.pages.close("page:settings");

  const backends = host.querySelector<HTMLButtonElement>(
    '[data-testid="backends-sidebar-toggle"]',
  )!;
  expect(backends.getAttribute("aria-pressed")).toBe("false");
  expect(backends.getAttribute("data-tooltip-label")).toBe(
    "Machines\nManage machine connections",
  );
  backends.click();
  expect(backends.getAttribute("aria-pressed")).toBe("true");
  expect(backends.getAttribute("data-tooltip-label")).toBe(
    "Machines\nManage machine connections",
  );
  backends.click();
  expect(backends.getAttribute("data-tooltip-label")).toBe(
    "Machines\nManage machine connections",
  );

  const status = createSignal<SharedSessionStatus>("live");
  app.collabTabs.set(
    new Map([
      [
        app.activeTab()!.id,
        { session: { status } } as unknown as CollabTabState,
      ],
    ]),
  );
  try {
    await vi.waitFor(() =>
      expect(
        host
          .querySelector('[data-testid="tab-collab"]')
          ?.getAttribute("data-tooltip-label"),
      ).toBe("Shared session (live)"),
    );
    status.set("catching-up");
    const shared = host.querySelector<HTMLElement>(
      '[data-testid="tab-collab"]',
    )!;
    expect(shared.getAttribute("aria-label")).toBe(
      "Shared session (receiving changes)",
    );
    expect(shared.getAttribute("data-tooltip-label")).toBe(
      "Shared session (receiving changes)",
    );
    expect(shared.tabIndex).toBe(0);
    expect(shared.hasAttribute("title")).toBe(false);
  } finally {
    app.collabTabs.set(new Map());
  }
});
