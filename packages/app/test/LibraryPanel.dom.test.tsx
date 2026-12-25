// @vitest-environment happy-dom

import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  registerCatalog,
  setLocale,
  type CollectionEntry,
  type CollectionPage,
  type CollectionSource,
} from "@dinkster/core";
import { RequestFailure } from "@dinkster/client";
import { LibraryPanel } from "../src/LibraryPanel.js";
import "../src/locale.js";

const source = (
  id: string,
  label: string,
  entries: readonly CollectionEntry[],
): CollectionSource => ({
  id,
  label,
  page: async () => ({ items: entries, total: entries.length }),
});

const backend = {
  label: "Studio backend",
  protocol: "dinkster" as const,
  status: "connected" as const,
};
/** The tab of one source, as its radio in the row of tabs. */
const tab = (root: Element, id: string) =>
  root.querySelector<HTMLInputElement>(
    `.library-source-tabs input[value="${id}"]`,
  );

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  setLocale("en");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("LibraryPanel", () => {
  it("keeps the workflow import menu usable while workflow names refresh", async () => {
    const [tick, setTick] = createSignal(0);
    let finish!: (page: CollectionPage) => void;
    let first = true;
    const entry: CollectionEntry = { id: "copy", title: "Copied workflow" };
    const workflows: CollectionSource = {
      id: "workflows",
      label: "Workflows",
      page: () => {
        if (first) {
          first = false;
          return Promise.resolve({ items: [entry] });
        }
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    };
    const root = document.createElement("div");
    document.body.append(root);
    let opened = false;
    const dispose = render(
      () => (
        <LibraryPanel
          sources={[workflows]}
          refreshTick={tick}
          backend={() => backend}
          onImportWorkflows={() => {
            opened = true;
          }}
        />
      ),
      root,
    );
    try {
      await vi.waitFor(() =>
        expect(
          root.querySelector('[data-entry="copy"]')?.textContent,
        ).toContain("Copied workflow"),
      );
      setTick(1);
      await vi.waitFor(() => expect(finish).toBeDefined());
      root
        .querySelector<HTMLButtonElement>('button[aria-label="Options"]')!
        .click();
      await vi.waitFor(() =>
        expect(root.querySelector('[role="menuitem"]')?.textContent).toContain(
          "Add from another project",
        ),
      );
      finish({ items: [{ ...entry, title: "Copied workflow edited" }] });
      await vi.waitFor(() =>
        expect(
          root.querySelector('[data-entry="copy"]')?.textContent,
        ).toContain("Copied workflow edited"),
      );
      const action = root.querySelector<HTMLButtonElement>('[role="menuitem"]');
      expect(action).not.toBeNull();
      action!.click();
      expect(opened).toBe(true);
    } finally {
      dispose();
    }
  });

  it("keeps a named blueprint removal open while pending or refused, then removes it on retry", async () => {
    const entry: CollectionEntry = {
      id: "saved-color-tools",
      title: "Color tools",
      subtitle: "Saved today",
      actions: [{ id: "remove", label: "Remove" }],
    };
    const [entries, setEntries] = createSignal<readonly CollectionEntry[]>([
      entry,
    ]);
    const [tick, setTick] = createSignal(0);
    const [blueprintsFocus, setBlueprintsFocus] = createSignal<object>();
    let settle!: (ok: boolean) => void;
    const blueprints: CollectionSource = {
      id: "blueprints",
      label: "Blueprints",
      page: async () => ({ items: entries(), total: entries().length }),
    };
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <LibraryPanel
          backend={() => backend}
          sources={[
            source("packs", "Packs", [{ id: "pack", title: "Installed pack" }]),
            blueprints,
          ]}
          blueprintsFocus={blueprintsFocus()}
          refreshTick={tick}
          onAction={async () => {
            const ok = await new Promise<boolean>((resolve) => {
              settle = resolve;
            });
            if (ok) {
              setEntries([]);
              setTick((value) => value + 1);
            }
            return ok;
          }}
        />
      ),
      root,
    );
    try {
      await vi.waitFor(() =>
        expect(root.textContent).toContain("Installed pack"),
      );
      setBlueprintsFocus({});
      await vi.waitFor(() =>
        expect(
          root.querySelector('[data-entry="saved-color-tools"]'),
        ).not.toBeNull(),
      );
      tab(root, "packs")!.click();
      await vi.waitFor(() =>
        expect(root.textContent).toContain("Installed pack"),
      );
      setBlueprintsFocus({});
      await vi.waitFor(() =>
        expect(
          root.querySelector('[data-entry="saved-color-tools"]'),
        ).not.toBeNull(),
      );
      root
        .querySelector<HTMLElement>('[data-entry="saved-color-tools"]')!
        .click();
      expect(root.querySelector(".library-detail-initials svg")).not.toBeNull();
      root
        .querySelector<HTMLButtonElement>(
          '[data-testid="library-detail-action"][data-action="remove"]',
        )!
        .click();
      const dialog = () => root.querySelector<HTMLDialogElement>("dialog")!;
      const button = (label: string) =>
        [...dialog().querySelectorAll("button")].find(
          (item) => item.textContent === label,
        )!;
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(button("Cancel")),
      );
      expect(dialog().textContent).toContain("Color tools");
      expect(dialog().querySelector(".dinkster-row svg")).not.toBeNull();
      button("Cancel").click();
      expect(dialog()).toBeNull();
      expect(
        root.querySelector('[data-entry="saved-color-tools"]'),
      ).not.toBeNull();

      root
        .querySelector<HTMLButtonElement>(
          '[data-testid="library-detail-action"][data-action="remove"]',
        )!
        .click();
      button("Remove blueprint").click();
      expect(button("Cancel").disabled).toBe(true);
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      dialog().dispatchEvent(escape);
      expect(escape.defaultPrevented).toBe(true);
      expect(dialog().open).toBe(true);
      settle(false);
      await vi.waitFor(() =>
        expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
          "Color tools",
        ),
      );
      expect(button("Cancel").disabled).toBe(false);
      expect(
        root.querySelector('[data-entry="saved-color-tools"]'),
      ).not.toBeNull();
      button("Remove blueprint").click();
      settle(true);
      await vi.waitFor(() => {
        expect(dialog()).toBeNull();
        expect(
          root.querySelector('[data-entry="saved-color-tools"]'),
        ).toBeNull();
      });
    } finally {
      dispose();
    }
  });

  it("adds and withdraws a capability-controlled source without leaving its results reachable", async () => {
    const packs = source("packs", "Packs", [
      { id: "pack", title: "Installed pack" },
    ]);
    const boards = source("boards", "Boards", [
      { id: "review", title: "Review board" },
    ]);
    const [sources, setSources] = createSignal<readonly CollectionSource[]>([
      packs,
    ]);
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => <LibraryPanel backend={() => backend} sources={sources()} />,
      root,
    );
    await vi.waitFor(() =>
      expect(root.textContent).toContain("Installed pack"),
    );
    setSources([packs, boards]);
    tab(root, "boards")!.click();
    await vi.waitFor(() => expect(root.textContent).toContain("Review board"));
    setSources([packs]);
    await vi.waitFor(() => {
      expect(
        root
          .querySelector('[data-testid="library-overlay"]')
          ?.getAttribute("data-source"),
      ).toBe("packs");
      expect(tab(root, "boards")).toBeNull();
      expect(root.textContent).not.toContain("Review board");
      expect(root.textContent).toContain("Installed pack");
    });
    dispose();
  });

  it("updates open detail and loading chrome when the active locale changes", async () => {
    registerCatalog("de-DE", {
      "library.action.confirmDelete": "[Loschen bestatigen]",
      "library.backend": "[Server]",
      "library.detail.attributes": "[Eintragsmerkmale]",
      "library.detail.selected": "[Ausgewahlter Eintrag]",
      "library.results": "[Ergebnisse: {source}]",
      "library.search": "[Suche: {source}]",
      "library.source.collection": "[Bibliothekssammlung]",
      "library.state.loading.directDetail": "[Lese {source} von {backend}.]",
      "library.state.loading.title": "[Lade {source}]",
    });
    let releaseBlueprints!: (page: {
      items: readonly CollectionEntry[];
      total: number;
    }) => void;
    const blueprintSource: CollectionSource = {
      id: "blueprints",
      label: "Blueprints",
      page: () =>
        new Promise((resolve) => {
          releaseBlueprints = resolve;
        }),
    };
    const entry: CollectionEntry = {
      id: "pack.proof",
      title: "Pack supplied title",
      badges: ["pack supplied badge"],
      details: [{ label: "pack field", text: "pack supplied value" }],
      actions: [{ id: "delete", label: "Pack supplied delete" }],
    };
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <LibraryPanel
          backend={() => backend}
          sources={[source("packs", "Packs", [entry]), blueprintSource]}
          onAction={() => {}}
        />
      ),
      root,
    );

    await vi.waitFor(() =>
      expect(root.querySelector('[data-entry="pack.proof"]')).not.toBeNull(),
    );
    root.querySelector<HTMLElement>('[data-entry="pack.proof"]')!.click();
    const detail = root.querySelector<HTMLElement>(
      '[data-testid="library-detail-rail"]',
    )!;
    const deleteAction = root.querySelector<HTMLButtonElement>(
      '[data-testid="library-detail-action"]',
    )!;
    deleteAction.click();
    expect(
      root.querySelector(".library-backend-context")?.textContent,
    ).toContain("MachineStudio backend");
    expect(
      root
        .querySelector('.library-source-tabs [role="radiogroup"]')
        ?.getAttribute("aria-label"),
    ).toBe("Library collection");
    expect(detail.getAttribute("aria-label")).toBe("Selected library item");
    expect(deleteAction.textContent).toBe("Confirm delete");

    setLocale("de-DE");

    expect(
      root.querySelector(".library-backend-context")?.textContent,
    ).toContain("[Server]Studio backend");
    expect(
      root
        .querySelector('.library-source-tabs [role="radiogroup"]')
        ?.getAttribute("aria-label"),
    ).toBe("[Bibliothekssammlung]");
    expect(
      root
        .querySelector<HTMLInputElement>('[data-testid="collection-search"]')
        ?.getAttribute("aria-label"),
    ).toBe("[Suche: packs]");
    expect(detail.getAttribute("aria-label")).toBe("[Ausgewahlter Eintrag]");
    expect(
      detail
        .querySelector(".library-detail-badges")
        ?.getAttribute("aria-label"),
    ).toBe("[Eintragsmerkmale]");
    expect(deleteAction.textContent).toBe("[Loschen bestatigen]");
    expect(detail.textContent).toContain("Pack supplied title");
    expect(detail.textContent).toContain("pack supplied badge");
    expect(detail.textContent).toContain("pack supplied value");

    setLocale("en");
    tab(root, "blueprints")!.click();
    await vi.waitFor(() =>
      expect(
        root.querySelector(".collection-state-list")?.textContent,
      ).toContain("Loading blueprints"),
    );
    setLocale("de-DE");
    const transition = root.querySelector<HTMLElement>(
      ".collection-state-list",
    )!;
    expect(transition.textContent).toContain("[Lade blueprints]");
    const search = root.querySelector<HTMLInputElement>(
      '[data-testid="collection-search"]',
    )!;
    expect(search.getAttribute("aria-controls")).toBe(transition.id);
    expect(root.querySelector('[data-entry="pack.proof"]')).toBeNull();
    releaseBlueprints({ items: [], total: 0 });
    dispose();
  });

  it("presents backend provenance, the tabs in one row, and each item on the shared row", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const [backendContext, setBackendContext] = createSignal<{
      readonly label: string;
      readonly protocol: "dinkster";
      readonly status: "connected" | "disconnected";
    }>(backend);
    const dispose = render(
      () => (
        <LibraryPanel
          backend={backendContext}
          sources={[
            source("workflows", "Workflows", [
              {
                id: "portrait",
                title: "Portrait upscale",
                subtitle: "Modified today, 9:59 AM",
                badges: ["review"],
              },
            ]),
            source("blueprints", "Blueprints", []),
            source("packs", "Packs", [
              {
                id: "pack.long",
                title: "Long Pack",
                details: [{ label: "pack id", text: "pack.long" }],
              },
            ]),
          ]}
        />
      ),
      root,
    );

    await vi.waitFor(() =>
      expect(root.querySelector('[data-entry="portrait"]')).not.toBeNull(),
    );
    expect(
      root.querySelector(".library-backend-context")?.textContent,
    ).toContain("Studio backend");
    expect(
      root.querySelector(".library-backend-context")?.textContent,
    ).toContain("Dinkster - connected");
    expect(
      root
        .querySelector<HTMLInputElement>('[data-testid="collection-search"]')
        ?.getAttribute("aria-label"),
    ).toBe("Search workflows");
    expect(
      [
        ...root.querySelectorAll<HTMLInputElement>(
          ".library-source-tabs input",
        ),
      ].map((input) => input.value),
    ).toEqual(["workflows", "blueprints", "packs"]);
    expect(tab(root, "workflows")!.checked).toBe(true);
    // The row is the item's icon, its name and one line; its labels stay in the selected item's card.
    const entry = root.querySelector('[data-entry="portrait"]')!;
    expect(entry.querySelector(".asset-picture svg")).not.toBeNull();
    expect(entry.querySelector(".asset-row-name")?.textContent).toBe(
      "Portrait upscale",
    );
    expect(entry.querySelector(".asset-row-facts")?.textContent).toBe(
      "Modified today, 9:59 AM",
    );
    expect(entry.textContent).not.toContain("review");
    expect(root.querySelector('[data-testid="collection-more"]')).toBeNull();
    expect(root.querySelector('[data-testid="collection-mode"]')).toBeNull();
    tab(root, "blueprints")!.click();
    expect(
      root
        .querySelector<HTMLInputElement>('[data-testid="collection-search"]')
        ?.getAttribute("aria-label"),
    ).toBe("Search blueprints");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("No saved blueprints"),
    );
    setBackendContext({ ...backend, status: "disconnected" });
    await vi.waitFor(() =>
      expect(
        root.querySelector(".library-backend-context")?.textContent,
      ).toContain("disconnected"),
    );
    expect(
      root
        .querySelector('[data-testid="library-overlay"]')
        ?.getAttribute("data-source"),
    ).toBe("blueprints");
    expect(tab(root, "blueprints")!.checked).toBe(true);
    dispose();
  });

  it("copies diagnostics from the menu without displaying them and preserves item actions", async () => {
    const onAction = vi.fn();
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const workflow: CollectionEntry = {
      id: "workflow/with/a/very/long/id",
      title: "Workflow with a long descriptive name",
      subtitle: "Modified today, 9:59 AM",
      description: "Adjust colors in a picture.",
      badges: ["review"],
      diagnostics: JSON.stringify({
        id: "workflow/with/a/very/long/id",
        digest: `blake3:${"a".repeat(64)}`,
      }),
      actions: [{ id: "open", label: "Open workflow" }],
    };
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <LibraryPanel
          backend={() => backend}
          sources={[source("workflows", "Workflows", [workflow])]}
          onAction={onAction}
        />
      ),
      root,
    );

    await vi.waitFor(() =>
      expect(
        root.querySelector('[data-entry="workflow/with/a/very/long/id"]'),
      ).not.toBeNull(),
    );
    expect(
      root.querySelector('[data-testid="library-detail-rail"]')?.textContent,
    ).toBe("Nothing selected");
    expect(root.querySelector(".library-source-tabs")).toBeNull();
    root
      .querySelector<HTMLElement>(
        '[data-entry="workflow/with/a/very/long/id"]',
      )!
      .click();
    const rail = root.querySelector('[data-testid="library-detail-rail"]')!;
    expect(rail.textContent).toContain("Adjust colors in a picture.");
    expect(rail.textContent).not.toContain("workflow/with/a/very/long/id");
    expect(rail.textContent).not.toContain("blake3:");
    rail
      .querySelector<HTMLButtonElement>('button[aria-label="Item actions"]')!
      .click();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="menuitem"]')?.textContent).toBe(
        "Copy details",
      ),
    );
    document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
    expect(writeText).toHaveBeenCalledWith(workflow.diagnostics);
    const action = root.querySelector<HTMLButtonElement>(
      '[data-testid="library-detail-action"]',
    )!;
    expect(action.textContent).toBe("Open workflow");
    action.click();
    expect(onAction).toHaveBeenCalledWith("workflows", workflow, "open");
    dispose();
  });

  it("resets detail position and destructive confirmation when selection changes", async () => {
    const onAction = vi.fn();
    const first: CollectionEntry = {
      id: "run.first",
      title: "First run",
      details: [{ label: "run id", text: "run.first" }],
      actions: [{ id: "delete", label: "Delete run" }],
    };
    const second: CollectionEntry = {
      id: "run.second",
      title: "Second run",
      details: [{ label: "run id", text: "run.second" }],
      actions: [{ id: "delete", label: "Delete run" }],
    };
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <LibraryPanel
          backend={() => backend}
          sources={[source("runs", "Runs", [first, second])]}
          onAction={onAction}
        />
      ),
      root,
    );

    await vi.waitFor(() =>
      expect(root.querySelector('[data-entry="run.first"]')).not.toBeNull(),
    );
    root.querySelector<HTMLElement>('[data-entry="run.first"]')!.click();
    const rail = root.querySelector<HTMLElement>(
      '[data-testid="library-detail-rail"]',
    )!;
    const action = (): HTMLButtonElement =>
      root.querySelector<HTMLButtonElement>(
        '[data-testid="library-detail-action"]',
      )!;
    action().click();
    expect(action().textContent).toBe("Confirm delete");
    rail.scrollTop = 120;

    root.querySelector<HTMLElement>('[data-entry="run.second"]')!.click();
    await vi.waitFor(() => expect(rail.scrollTop).toBe(0));
    expect(action().textContent).toBe("Delete run");
    action().click();
    expect(action().textContent).toBe("Confirm delete");
    expect(onAction).not.toHaveBeenCalled();
    dispose();
  });

  it("announces loading, error, and activity-specific empty states", async () => {
    let resolve!: (page: {
      items: readonly CollectionEntry[];
      total: number;
    }) => void;
    const pending: CollectionSource = {
      id: "packs",
      label: "Packs",
      page: () =>
        new Promise((done) => {
          resolve = done;
        }),
    };
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => <LibraryPanel backend={() => backend} sources={[pending]} />,
      root,
    );
    await vi.waitFor(() =>
      expect(
        [...root.querySelectorAll('[role="status"]')].map(
          (element) => element.textContent,
        ),
      ).toContainEqual(expect.stringContaining("Loading packs")),
    );
    expect(root.textContent).toContain("Loading packs");
    expect(
      root.querySelector('[data-testid="library-detail-rail"]'),
    ).toBeNull();
    resolve({ items: [], total: 0 });
    await vi.waitFor(() =>
      expect(root.textContent).toContain("No packs available"),
    );
    dispose();

    const failed: CollectionSource = {
      id: "blueprints",
      label: "Blueprints",
      page: async () => {
        throw new RequestFailure("GET", "/api/library", 503, "catalog offline");
      },
    };
    const disposeFailed = render(
      () => <LibraryPanel backend={() => backend} sources={[failed]} />,
      root,
    );
    await vi.waitFor(() =>
      expect(root.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not load blueprints",
      ),
    );
    expect(
      root.querySelector('[data-testid="library-detail-rail"]'),
    ).toBeNull();
    expect(
      root.querySelector('[role="alert"] [data-testid="collection-retry"]'),
    ).not.toBeNull();
    expect(root.textContent).not.toContain("catalog offline");
    disposeFailed();

    const disposeHistory = render(
      () => (
        <LibraryPanel
          backend={() => backend}
          sources={[source("history", "History", [])]}
        />
      ),
      root,
    );
    await vi.waitFor(() =>
      expect(
        root.querySelector('[data-collection-state="empty"]')?.textContent,
      ).toContain("No local execution snapshots"),
    );
    disposeHistory();
  });
});
