import { render } from "solid-js/web";
import { createSignal as createSolidSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { createWidgetRegistry } from "@dinkster/widgets";
import {
  asLinkId,
  asNodeId,
  asPortId,
  coreCommandRegistry,
  createSignal,
  DocumentStore,
  importLitegraph,
  inputsOf,
  parseDinksterSchema,
  type CompileArtifact,
  type Json,
} from "@dinkster/core";
import type { ExecutionState, MountSettings } from "@dinkster/client";
import type { AppState, Tab } from "../src/app-state.js";
import {
  WidgetEditor,
  type WidgetEditorProps,
  type WidgetEditorState,
} from "../src/WidgetEditor.js";
import { CurveSpace, SaveTargetSpace } from "../src/InNodeEditorSpaces.js";
import { shortcutApp } from "./fixtures/workflow-app.js";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("fills a number field lookup in place without moving its facts or changing the draft", async () => {
  const registry = createWidgetRegistry();
  const app = { ...shortcutApp(), widgetRegistryForTab: () => registry } as unknown as AppState;
  const [pending, setPending] = createSolidSignal(true);
  const spec = {
    widgetType: "INT",
    options: { min: 0, max: 512, step: 1 },
    default: 24,
  };
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <WidgetEditor
        app={app}
        ed={{
          tab: {} as Tab,
          graphId: "g0",
          label: "Width",
          target: { kind: "local", commit: () => {}, cancel: () => {} },
          spec,
          multiline: false,
          initial: null,
          rect: { x: 0, y: 0, width: 260, height: 24 },
          inRow: {
            look: "original",
            nodeTop: 0,
            nodeBottom: 100,
            storedAtOpen: null,
            automatic: () => ({
              state: pending() ? "loading" : "worked-out",
              value: 24,
            }),
            lookups: {
              current: () => ({
                spec,
                looked: pending()
                  ? {
                      min: {
                        state: "loading" as const,
                        call: { lookup: "minimum", args: [] },
                      },
                      step: {
                        state: "loading" as const,
                        call: { lookup: "step", args: [] },
                      },
                    }
                  : {},
              }),
              refresh: () => {},
            },
          },
        }}
        viewport={() => ({ x: 0, y: 0, scale: 1 })}
        onClose={() => {}}
      />
    ),
    root,
  );
  try {
    const input = root.querySelector<HTMLInputElement>("input")!;
    const facts = () =>
      [...root.querySelectorAll("dt")].map((label) => label.textContent);
    expect(facts()).toEqual(["Range", "Step", "Default"]);
    expect(input.value).toBe("");
    setPending(false);
    await vi.waitFor(() =>
      expect(root.textContent).toContain("automatic (24)"),
    );
    expect(facts()).toEqual(["Range", "Step", "Default"]);
    expect(root.textContent).toContain("0 to 512");
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("24");
    input.value = "31";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(facts()).toEqual(["Range", "Step", "Default"]);
  } finally {
    dispose();
  }
});

it.each([false, true])(
  "commits arithmetic in a local in-row editor on Tab (reverse: %s)",
  async (reverse) => {
    const registry = createWidgetRegistry();
    const app = { ...shortcutApp(), widgetRegistryForTab: () => registry } as unknown as AppState;
    let value: unknown = 1;
    let closed = false;
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <WidgetEditor
          app={app}
          ed={{
            tab: {} as Tab,
            graphId: "g0",
            label: "Amount",
            target: {
              kind: "local",
              commit: (next) => {
                value = next;
              },
              cancel: () => {},
            },
            spec: {
              widgetType: "INT",
              options: { min: 0, max: 100, step: 1 },
              default: 1,
            },
            multiline: false,
            initial: 1,
            rect: { x: 0, y: 0, width: 180, height: 24 },
            inRow: {
              look: "flat-title",
              nodeTop: 0,
              nodeBottom: 100,
              storedAtOpen: 1,
            },
          }}
          viewport={() => ({ x: 0, y: 0, scale: 1 })}
          onClose={() => {
            closed = true;
          }}
        />
      ),
      root,
    );
    try {
      const input = root.querySelector<HTMLInputElement>("input")!;
      input.value = "13+6";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: reverse,
          bubbles: true,
          cancelable: true,
        }),
      );
      await vi.waitFor(() => expect(closed).toBe(true));
      expect(value).toBe(19);
    } finally {
      dispose();
    }
  },
);

it("keeps the Save mount filter query while narrowing choices and clears it when reopened", async () => {
  const commit = vi.fn(async () => true);
  const dispose = render(
    () => (
      <SaveTargetSpace
        app={shortcutApp()}
        value={{ mount: "p-2372-output", prefix: "renders/first" }}
        wired={false}
        fetchMounts={async () => ({
          activeOutputMount: "p-2372-output",
          mountChangesAllowed: false,
          mounts: [
            {
              id: "p-2372-output",
              name: "Film output",
              mode: "readwrite",
              state: "ready",
            },
            {
              id: "alternate",
              name: "Alternate folder",
              mode: "readwrite",
              state: "ready",
            },
          ],
        })}
        commit={commit}
        queue={() => {}}
      />
    ),
    document.body,
  );
  try {
    const mount = document.querySelector<HTMLButtonElement>("button")!;
    await vi.waitFor(() => expect(mount.textContent).toContain("Film output"));
    mount.click();
    const filter = document.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    )!;
    for (const character of "tern") {
      filter.value += character;
      filter.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    }
    expect(filter.value).toBe("tern");
    expect(
      [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent,
      ),
    ).toEqual(["Alternate folder"]);
    filter.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.querySelector('input[role="combobox"]')).toBeNull();
    mount.click();
    expect(
      document.querySelector<HTMLInputElement>('input[role="combobox"]')!.value,
    ).toBe("");
    expect(
      [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent,
      ),
    ).toEqual(["Film output", "Alternate folder"]);
    expect(
      document.querySelector('[role="option"][aria-selected="true"]')
        ?.textContent,
    ).toBe("Film output");
    expect(commit).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("edits only unwired mapped Save parts and discards a draft when that part becomes blocked", async () => {
  const [mode, setMode] = createSolidSignal<
    "name-wired" | "mount-unknown" | "readOnly" | "disabled"
  >("name-wired");
  const changes: Json[] = [];
  const dispose = render(
    () => (
      <SaveTargetSpace
        app={shortcutApp()}
        value={undefined}
        wired={false}
        parts={{
          mount: {
            value: mode() === "mount-unknown" ? undefined : "archive",
            wired: mode() === "mount-unknown",
            readOnly: false,
            disabled: false,
          },
          name: {
            value: mode() === "name-wired" ? "arriving/name" : "stored/name",
            wired: mode() === "name-wired",
            readOnly: mode() === "readOnly",
            disabled: mode() === "disabled",
          },
        }}
        fetchMounts={async () => ({
          activeOutputMount: "output",
          mountChangesAllowed: false,
          mounts: [
            { id: "output", mode: "readwrite", state: "ready" },
            { id: "archive", mode: "readwrite", state: "ready" },
          ],
        })}
        commit={async (value) => {
          changes.push(value);
          return true;
        }}
        queue={() => {}}
      />
    ),
    document.body,
  );
  try {
    const name = document.querySelector("input")!;
    const mount = document.querySelector("button")!;
    await vi.waitFor(() => expect(mount.textContent).toContain("archive"));
    expect(name.value).toBe("arriving/name");
    expect(name.readOnly).toBe(true);
    setMode("mount-unknown");
    expect(mount.textContent).toContain("Not known yet");
    expect(name.value).toBe("stored/name");
    expect(name.readOnly).toBe(false);
    name.value = "new/name";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    name.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await vi.waitFor(() => expect(changes).toEqual([{ prefix: "new/name" }]));
    for (const state of ["readOnly", "disabled"] as const) {
      setMode("mount-unknown");
      name.value = "discard/name";
      name.dispatchEvent(new Event("input", { bubbles: true }));
      setMode(state);
      expect(name.value).toBe("stored/name");
      expect(name.readOnly).toBe(true);
      name.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await Promise.resolve();
      expect(changes).toHaveLength(1);
    }
  } finally {
    dispose();
  }
});

it("drops an open Save target draft when access changes and keeps its stored name selectable without writing", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const [access, setAccess] = createSolidSignal<
    "editable" | "readOnly" | "disabled"
  >("editable");
  const commit = vi.fn(async () => true);
  const queue = vi.fn();
  const preview = vi.fn();
  const dispose = render(
    () => (
      <SaveTargetSpace
        app={shortcutApp()}
        value={{ mount: "output", prefix: "stored/name" }}
        wired={false}
        readOnly={access() === "readOnly"}
        disabled={access() === "disabled"}
        preview={preview}
        fetchMounts={async () => ({
          activeOutputMount: "output",
          mountChangesAllowed: false,
          mounts: [{ id: "output", mode: "readwrite", state: "ready" }],
        })}
        commit={commit}
        queue={queue}
      />
    ),
    root,
  );
  try {
    const name = root.querySelector("input")!;
    const mount = root.querySelector("button")!;
    await vi.waitFor(() => expect(mount.textContent).toContain("Outputs"));
    for (const state of ["readOnly", "disabled"] as const) {
      name.value = "uncommitted/name";
      name.dispatchEvent(new InputEvent("input", { bubbles: true }));
      mount.click();
      expect(document.querySelector('[role="listbox"]')).not.toBeNull();
      setAccess(state);
      expect(name.value).toBe("stored/name");
      expect(name.readOnly).toBe(true);
      expect(mount.getAttribute("aria-disabled")).toBe("true");
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      name.focus();
      name.select();
      expect([name.selectionStart, name.selectionEnd]).toEqual([0, 11]);
      name.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
        }),
      );
      name.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
      expect(commit).not.toHaveBeenCalled();
      expect(queue).not.toHaveBeenCalled();
      expect(preview).toHaveBeenLastCalledWith(undefined);
      setAccess("editable");
      expect(name.readOnly).toBe(false);
      expect(name.value).toBe("stored/name");
    }
  } finally {
    dispose();
  }
});

it("keeps mount recovery inside the Save target editor without changing a wired target", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const [wired, setWired] = createSolidSignal(false);
  const [requestState, setRequestState] = createSolidSignal(0);
  const [value, setValue] = createSolidSignal<Json>({
    mount: "usb1",
    prefix: "shots/shot_042",
  });
  const commit = vi.fn(async () => true);
  const dispose = render(
    () => (
      <SaveTargetSpace
        app={shortcutApp()}
        value={value()}
        wired={wired()}
        help="Relative name only"
        fetchMounts={async () => {
          requestState();
          return {
            activeOutputMount: "output",
            mountChangesAllowed: false,
            mounts: [{ id: "output", mode: "readwrite", state: "ready" }],
          };
        }}
        commit={commit}
        queue={() => {}}
      />
    ),
    root,
  );
  const button = (label: string) =>
    [...root.querySelectorAll("button")].find(
      (entry) => entry.textContent === label,
    );
  try {
    await vi.waitFor(() =>
      expect(
        root.querySelector(".dinkster-canvas-editor-note")?.textContent,
      ).toContain('"Not available" not found.'),
    );
    expect(
      root.querySelector(".dinkster-canvas-target-value-text")?.textContent,
    ).toBe("Not available");
    setRequestState(1);
    expect(button("Use project default")).toBeUndefined();
    expect(
      root
        .querySelector(".dinkster-canvas-target-name")
        ?.getAttribute("data-tooltip-label"),
    ).toBe("Relative name only");
    button("Details")!.click();
    const recovery = document.querySelector(
      '[role="dialog"] button',
    ) as HTMLButtonElement;
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      '"Not available" is not on this machine.',
    );
    recovery.focus();
    const recoverKey = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    recovery.dispatchEvent(recoverKey);
    expect(recoverKey.defaultPrevented).toBe(false);
    recovery.click();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(root.querySelector(".dinkster-canvas-editor-note")).toBeNull();
    setValue({ mount: "usb1", prefix: "shots/shot_042" });
    expect(
      root.querySelector(".dinkster-canvas-target-value-text")?.textContent,
    ).toBe("Outputs");
    expect(root.querySelector("input")!.value).toBe("shots/shot_042");
    expect(document.activeElement).toBe(root.querySelector("input"));
    expect(commit).not.toHaveBeenCalled();
    expect(button("Reset to default")).toBeUndefined();
    expect(document.activeElement).toBe(root.querySelector("input"));
    expect(commit).not.toHaveBeenCalled();
    setWired(true);
    expect(button("Use project default")).toBeUndefined();
    expect(button("Reset to default")).toBeUndefined();
    expect(root.querySelector("input")!.readOnly).toBe(true);
  } finally {
    dispose();
  }
});

it("opens Storage for a missing target until the project output is writable, then restores the fix in the same field", async () => {
  const [ready, setReady] = createSolidSignal(false);
  let opened = 0;
  const root = document.createElement("div");
  document.body.append(root);
  const commit = vi.fn(async () => true);
  const dispose = render(
    () => (
      <SaveTargetSpace
        app={shortcutApp()}
        value={{ mount: "renders", prefix: "portraits/first" }}
        wired={false}
        fetchMounts={
          ready()
            ? async () => ({
                activeOutputMount: "output",
                mountChangesAllowed: false,
                mounts: [{ id: "output", mode: "readwrite", state: "ready" }],
              })
            : async () => ({
                activeOutputMount: "output",
                mountChangesAllowed: false,
                mounts: [{ id: "output", mode: "readwrite", state: "offline" }],
              })
        }
        openStorage={() => {
          opened++;
        }}
        commit={commit}
        queue={() => {}}
      />
    ),
    root,
  );
  const details = () =>
    [...root.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Details",
    )!;
  try {
    await vi.waitFor(() => expect(details()).toBeDefined());
    details().click();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      `"Not available" is missing and this project's output mount "Outputs" is not available.`,
    );
    const storage = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button',
    )!;
    expect(storage.textContent).toBe("Open Storage");
    storage.click();
    expect(opened).toBe(1);
    expect(root.querySelector("input")!.value).toBe("portraits/first");
    setReady(true);
    await vi.waitFor(() =>
      expect(
        root.querySelector(".dinkster-canvas-editor-note")?.textContent,
      ).toContain('"Not available" not found.'),
    );
    details().click();
    const fix = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button',
    )!;
    expect(fix.textContent).toBe("Use project default");
    fix.click();
    expect(
      root.querySelector(".dinkster-canvas-target-value-text")?.textContent,
    ).toBe("Outputs");
    expect(root.querySelector("input")!.value).toBe("portraits/first");
    expect(commit).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("selects the save name on opening and queues the atomically stored target only after commit succeeds", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  let saved: Json = { mount: "output", prefix: "before" };
  const queued: Json[] = [];
  const preview = vi.fn();
  let finish!: (ok: boolean) => void;
  const [wired, setWired] = createSolidSignal(false);
  const dispose = render(
    () => (
      <SaveTargetSpace
        app={shortcutApp()}
        value={saved}
        wired={wired()}
        fetchMounts={async () => ({
          activeOutputMount: "output",
          mountChangesAllowed: false,
          mounts: [
            { id: "output", mode: "readwrite", state: "ready" },
            { id: "archive", mode: "readwrite", state: "ready" },
          ],
        })}
        commit={async (value) => {
          const ok = await new Promise<boolean>((resolve) => {
            finish = resolve;
          });
          if (ok) saved = value;
          return ok;
        }}
        queue={() => queued.push(saved)}
        preview={preview}
      />
    ),
    root,
  );
  try {
    const name = root.querySelector("input")!;
    const mount = root.querySelector("button")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(name));
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, 6]);
    await vi.waitFor(() => expect(mount.textContent).toContain("Outputs"));
    mount.focus();
    mount.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((option) => option.textContent === "archive")!
      .click();
    name.focus();
    name.value = "after";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(saved).toEqual({ mount: "output", prefix: "before" });
    expect(preview).toHaveBeenLastCalledWith({
      mount: "archive",
      prefix: "after",
    });
    name.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(preview).toHaveBeenLastCalledWith(undefined);
    mount.focus();
    mount.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((option) => option.textContent === "archive")!
      .click();
    name.value = "after";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    name.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    expect(queued).toEqual([]);
    finish(true);
    await vi.waitFor(() =>
      expect(queued).toEqual([{ mount: "archive", prefix: "after" }]),
    );
    name.value = "refused";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    name.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
      }),
    );
    finish(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(queued).toEqual([{ mount: "archive", prefix: "after" }]);
    setWired(true);
    expect(preview).toHaveBeenLastCalledWith(undefined);
    name.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    await Promise.resolve();
    expect(saved).toEqual({ mount: "archive", prefix: "after" });
    expect(queued).toHaveLength(1);
  } finally {
    dispose();
  }
  expect(preview).toHaveBeenLastCalledWith(undefined);
});

it("stores Step interpolation without changing points", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const value = {
    interpolation: "linear" as const,
    points: [
      { position: 0.1, value: 0.2 },
      { position: 0.4, value: 0.8 },
      { position: 0.9, value: 0.3 },
    ],
  };
  const commit = vi.fn();
  const root = document.createElement("div");
  document.body.append(root);
  const mount = (interpolation: "linear" | "step") =>
    render(
      () => (
        <CurveSpace
          value={{ ...value, interpolation }}
          options={{}}
          histogram={undefined}
          histogramInput="none"
          commit={commit}
        />
      ),
      root,
    );
  let dispose = mount("linear");
  try {
    const choice = root.querySelector(".dinkster-canvas-editor-field-slot")!;
    (choice.querySelector("button") as HTMLButtonElement).click();
    const step = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((option) => option.textContent?.trim() === "Step")!;
    expect(step).toBeDefined();
    step.click();
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      ...value,
      interpolation: "step",
    });
    dispose();
    dispose = mount("step");
    expect(root.textContent).toContain("Step");
    expect(root.textContent).not.toContain("Histogram");
  } finally {
    dispose();
  }
});

it("draws a Step-only curve without a selector or a ramp even for an incoming linear value", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const value = {
    interpolation: "linear" as const,
    points: [
      { position: 0.1, value: 0.2 },
      { position: 0.4, value: 0.8 },
      { position: 0.9, value: 0.3 },
    ],
  };
  const root = document.createElement("div");
  document.body.append(root);
  const commit = vi.fn();
  const dispose = render(
    () => (
      <CurveSpace
        value={value}
        options={{ interpolations: ["step"] }}
        histogram={undefined}
        histogramInput="none"
        commit={commit}
      />
    ),
    root,
  );
  try {
    expect(root.textContent).not.toContain("Interpolation");
    expect(root.textContent).not.toContain("Histogram");
    const vertices = root
      .querySelector('.dinkster-canvas-curve-line[data-held="false"]')!
      .getAttribute("points")!
      .split(" ")
      .map((point) => point.split(",").map(Number));
    let jumps = 0;
    for (let index = 1; index < vertices.length; index++) {
      const [x, y] = vertices[index]!;
      const [beforeX, beforeY] = vertices[index - 1]!;
      expect(x === beforeX || y === beforeY).toBe(true);
      if (y !== beforeY) {
        expect(x).toBe(beforeX);
        jumps++;
      }
    }
    expect(jumps).toBe(2);
    expect(commit).not.toHaveBeenCalled();
    expect(value.interpolation).toBe("linear");
  } finally {
    dispose();
  }
});

it("bounds an expanded Step plot without changing extreme source points", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const value = {
    interpolation: "step" as const,
    points: [
      { position: -1e308, value: -2 },
      { position: 0.25, value: 0.4 },
      { position: 0.75, value: 2 },
      { position: 1e308, value: 0.8 },
    ],
  };
  const root = document.createElement("div");
  document.body.append(root);
  const commit = vi.fn();
  const dispose = render(
    () => (
      <CurveSpace
        value={value}
        options={{}}
        histogram={undefined}
        histogramInput="none"
        commit={commit}
      />
    ),
    root,
  );
  try {
    const vertices = Array.from(
      root.querySelectorAll(".dinkster-canvas-curve-line"),
    ).flatMap((line) =>
      line
        .getAttribute("points")!
        .split(" ")
        .map((point) => point.split(",").map(Number)),
    );
    const expected = [
      [8.5, 171.5],
      [84.25, 171.5],
      [84.25, 106.3],
      [235.75, 106.3],
      [235.75, 8.5],
      [311.5, 8.5],
    ];
    expect(vertices).toHaveLength(expected.length);
    vertices.forEach((point, index) =>
      point.forEach((coordinate, axis) =>
        expect(coordinate).toBeCloseTo(expected[index]![axis]!),
      ),
    );
    const handles = root.querySelectorAll(".dinkster-canvas-curve-point");
    expect(handles).toHaveLength(1);
    expect(Number(handles[0]!.getAttribute("cx"))).toBeCloseTo(84.25);
    expect(Number(handles[0]!.getAttribute("cy"))).toBeCloseTo(106.3);
    expect(commit).not.toHaveBeenCalled();
    expect(value.points[0]!.position).toBe(-1e308);
  } finally {
    dispose();
  }
});

it("bounds decoded crop previews and releases late results", async () => {
  const inputId = "crop_region";
  const initial = { x: 0, y: 0, width: 12, height: 7 };
  const schema = parseDinksterSchema("PreviewFixture", {
    body: [
      {
        kind: "input",
        id: "image",
        type: { kind: "concrete", types: ["IMAGE"] },
        required: false,
      },
      {
        kind: "input",
        id: inputId,
        type: { kind: "concrete", types: ["BOUNDING_BOX"] },
        default: initial,
        widget: { type: "BOUNDING_BOX" },
      },
    ],
  }).schema!;
  const imported = importLitegraph(
    {
      nodes: [{ id: 1, type: schema.type, widgets_values: [initial] }],
      links: [],
    },
    () => schema,
  ).document!;
  const graph = imported.graphs.g0!;
  const store = new DocumentStore(
    {
      ...imported,
      graphs: {
        g0: {
          ...graph,
          nodes: {
            ...graph.nodes,
            source: { id: asNodeId("source"), type: "Source", values: {} },
          },
          links: {
            image: {
              id: asLinkId("image"),
              from: { node: asNodeId("source"), port: asPortId("IMAGE") },
              to: { node: asNodeId("n1"), port: asPortId("image") },
            },
          },
        },
      },
    },
    coreCommandRegistry(),
  );
  const tab = {
    store,
    graphStack: createSignal(["g0"]),
    instancePath: createSignal([]),
  } as unknown as Tab;
  const artifact = {
    snapshot: store.doc,
    connection: "native",
    schemaHash: "schema",
    prompt: {
      source: { class_type: "Source", inputs: {} },
      n1: { class_type: schema.type, inputs: {} },
    },
    provenance: { toSource: { source: "source", n1: "n1" }, fromSource: {} },
  } as unknown as CompileArtifact;
  const execution = {
    key: "preview",
    status: "completed",
    ref: { connection: "native", prompt: "job" },
    artifact,
    nodes: {},
    outputs: { source: {} },
    previews: {},
  } as unknown as ExecutionState;
  const registry = createWidgetRegistry();
  const values = {
    peek: async () => ({
      available: true,
      descriptor: { typeId: "IMAGE" },
      renditions: [{ kind: "png", mime: "image/png", default: true }],
    }),
    read: async (
      _query: unknown,
      _descriptor: unknown,
      consume: () => Promise<void>,
    ) => consume(),
    rendition: async () => ({
      available: true,
      mime: "image/png",
      bytes: new ArrayBuffer(1),
    }),
  };
  const backend = {
    id: "native",
    protocol: "dinkster",
    connection: { values: () => values },
  };
  const app = {
    widgetRegistry: registry,
    widgetRegistryForTab: () => registry,
    registryForTab: () => ({ resolve: (type: string) => (type === schema.type ? schema : undefined) }),
    store: { executions: createSignal(new Map()) },
    executionForTab: () => execution,
    compilePreviews: { compileTabCached: () => ({ ok: true, artifact }) },
    backendForTab: () => backend,
  } as unknown as AppState;
  const context = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    fill() {},
    strokeRect() {},
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  for (const [width, height, closed, accepted] of [
    [4096, 17, false, true],
    [13, 4096, false, true],
    [4097, 17, false, false],
    [13, 4097, false, false],
    [0, 17, false, false],
    [13, 0, false, false],
    [13, 7, true, false],
  ] as const) {
    context.drawImage.mockClear();
    const bitmap = { width, height, close: vi.fn() };
    let finish!: () => void;
    const decode = vi.fn(
      () =>
        new Promise<typeof bitmap>((resolve) => {
          finish = () => resolve(bitmap);
        }),
    );
    vi.stubGlobal("createImageBitmap", decode);
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <WidgetEditor
          app={app}
          ed={{
            tab,
            graphId: "g0",
            label: "Preview",
            target: {
              kind: "input",
              nodeId: "n1",
              valueKey: inputId,
              parts: { writes: {}, reads: { image: "image" } },
            },
            spec: inputsOf(schema)[1]!.widget,
            multiline: false,
            initial,
            rect: { x: 0, y: 0, width: 180, height: 24 },
          }}
          viewport={() => ({ x: 0, y: 0, scale: 1 })}
          onClose={() => {}}
        />
      ),
      root,
    );
    try {
      await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
      const canvas = root.querySelector("canvas")!;
      const originalSize = [canvas.width, canvas.height];
      if (closed) dispose();
      finish();
      if (accepted) {
        await vi.waitFor(() => expect(context.drawImage).toHaveBeenCalled());
        expect(bitmap.close).not.toHaveBeenCalled();
        expect([canvas.width, canvas.height]).toEqual([width, height]);
      } else {
        await vi.waitFor(() => expect(bitmap.close).toHaveBeenCalledOnce());
        expect(context.drawImage).not.toHaveBeenCalled();
        expect([canvas.width, canvas.height]).toEqual(originalSize);
      }
    } finally {
      finish?.();
      dispose();
      root.remove();
    }
    expect(bitmap.close).toHaveBeenCalledOnce();
  }
});

it("edits a crop region atomically, rejects invalid drafts and supports undo", async () => {
  const initial = { x: 3, y: 7, width: 91, height: 23 };
  const schema = parseDinksterSchema("CropFixture", {
    body: [
      {
        kind: "input",
        id: "crop_region",
        type: { kind: "concrete", types: ["BOUNDING_BOX"] },
        default: initial,
        widget: { type: "BOUNDING_BOX", component: "ImageCrop" },
      },
    ],
  }).schema!;
  const imported = importLitegraph(
    {
      nodes: [{ id: 1, type: schema.type, widgets_values: [initial] }],
      links: [],
    },
    () => schema,
  );
  const store = new DocumentStore(imported.document!, coreCommandRegistry());
  const tab = { store } as unknown as Tab;
  const registry = createWidgetRegistry();
  const app = {
    widgetRegistry: registry,
    widgetRegistryForTab: () => registry,
    dispatchEditTo: (
      _tab: Tab,
      command: Parameters<DocumentStore["dispatch"]>[0],
    ) => store.dispatch(command),
  } as unknown as AppState;
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <WidgetEditor
        app={app}
        ed={{
          tab,
          graphId: "g0",
          target: { kind: "input", nodeId: "n1", valueKey: "crop_region" },
          label: "Crop region",
          spec: inputsOf(schema)[0]!.widget,
          multiline: false,
          rect: { x: 0, y: 0, width: 180, height: 24 },
          initial,
        }}
        viewport={() => ({ x: 0, y: 0, scale: 1 })}
        onClose={() => {}}
      />
    ),
    root,
  );
  const input = (field: string, value: string) => {
    const control = root.querySelector<HTMLInputElement>(
      `#bounding-box-${field}`,
    )!;
    expect(control.getAttribute("aria-labelledby")).toBeTruthy();
    control.value = value;
    control.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const apply = Array.from(root.querySelectorAll("button")).find(
    (button) => button.textContent === "Apply crop",
  )!;
  input("width", "");
  expect(apply.disabled).toBe(true);
  input("width", "12.5");
  expect(apply.disabled).toBe(true);
  input("width", "12");
  input("height", "5");
  input("x", "17");
  expect(store.doc.graphs.g0!.nodes.n1!.values.crop_region).toEqual(initial);
  apply.click();
  await vi.waitFor(() =>
    expect(store.doc.graphs.g0!.nodes.n1!.values.crop_region).toEqual({
      x: 17,
      y: 7,
      width: 12,
      height: 5,
    }),
  );
  expect(store.undo()).toBe(true);
  expect(store.doc.graphs.g0!.nodes.n1!.values.crop_region).toEqual(initial);
  dispose();
});

it("chooses a usable folder directly, retains unavailable selections and retries a failed list without storing", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const schema = parseDinksterSchema("SaveFixture", {
    body: [
      {
        kind: "row",
        rows: [
          {
            kind: "input",
            id: "filename_prefix",
            type: { kind: "concrete", types: ["STRING"] },
            default: "frames/session",
          },
          {
            kind: "input",
            id: "mount",
            type: { kind: "concrete", types: ["MOUNT"] },
            required: false,
            default: null,
            widget: { type: "MOUNT" },
          },
        ],
      },
    ],
  }).schema!;
  const imported = importLitegraph(
    {
      nodes: [
        { id: 1, type: schema.type, widgets_values: ["frames/session", null] },
      ],
      links: [],
    },
    () => schema,
  );
  const store = new DocumentStore(imported.document!, coreCommandRegistry());
  const tab = { store } as unknown as Tab;
  const registry = createWidgetRegistry();
  let fail = false;
  let hold = false;
  let inserted = false;
  const pending: (() => void)[] = [];
  const principalGeneration = createSignal(0);
  let mountsChanged = () => {};
  const connection = {
    principalGeneration,
    onMountsChanged: (read: () => void) => {
      mountsChanged = read;
      return () => {
        mountsChanged = () => {};
      };
    },
    fetchModelSettings: async () => ({ locations: [] }),
    fetchMountSettings: async (): Promise<MountSettings> => {
      const settings = {
        activeOutputMount: "archive",
        mountChangesAllowed: false,
        mounts: [
          ...(inserted
            ? [
                {
                  id: "new-folder",
                  mode: "readwrite" as const,
                  state: "ready" as const,
                },
              ]
            : []),
          {
            id: "archive",
            mode: "readwrite" as const,
            state: "ready" as const,
          },
          { id: "reference", mode: "read" as const, state: "ready" as const },
          {
            id: "offline",
            mode: "readwrite" as const,
            state: "missing" as const,
          },
          {
            id: "denied",
            mode: "readwrite" as const,
            state: "ready" as const,
            saveError: "Cannot save here: Permission denied",
          },
        ],
      };
      if (hold) await new Promise<void>((resolve) => pending.push(resolve));
      if (fail) throw new Error("/private/folder");
      return settings;
    },
  };
  const app = {
    widgetRegistry: registry,
    widgetRegistryForTab: () => registry,
    backendForTab: () => ({ protocol: "dinkster", connection }),
    dispatchEditTo: (
      _tab: Tab,
      command: Parameters<DocumentStore["dispatch"]>[0],
    ) => store.dispatch(command),
  } as unknown as AppState;
  const root = document.createElement("div");
  document.body.append(root);
  const open = () =>
    render(
      () => (
        <WidgetEditor
          app={app}
          ed={{
            tab,
            graphId: "g0",
            target: { kind: "input", nodeId: "n1", valueKey: "mount" },
            label: "Mount",
            spec: inputsOf(schema)[1]!.widget,
            declaredType: inputsOf(schema)[1]!.type,
            viewId: "core.mount",
            inRow: {
              look: "flat-title",
              nodeTop: 0,
              nodeBottom: 100,
              storedAtOpen: store.doc.graphs.g0!.nodes.n1!.values.mount!,
            },
            multiline: false,
            rect: { x: 0, y: 0, width: 180, height: 24 },
            initial: store.doc.graphs.g0!.nodes.n1!.values.mount,
          }}
          viewport={() => ({ x: 0, y: 0, scale: 1 })}
          onClose={() => {}}
        />
      ),
      root,
    );
  let dispose = open();
  const options = () =>
    Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
  await vi.waitFor(() =>
    expect(options().map((option) => option.textContent)).toEqual([
      "Default output folder",
      "archive",
    ]),
  );
  options()[1]!.click();
  await vi.waitFor(() =>
    expect(store.doc.graphs.g0!.nodes.n1!.values.mount).toBe("archive"),
  );
  expect(store.doc.graphs.g0!.nodes.n1!.values).toEqual({
    filename_prefix: "frames/session",
    mount: "archive",
  });
  expect(store.undo()).toBe(true);
  expect(store.doc.graphs.g0!.nodes.n1!.values.mount).toBeNull();
  dispose();
  hold = true;
  dispose = open();
  expect(options().map((option) => option.textContent)).toEqual([
    "Default output folder",
    "archive",
  ]);
  expect(root.textContent).not.toContain("Loading folders");
  const kept = options()[1]!;
  pending.splice(0).forEach((resolve) => resolve());
  inserted = true;
  mountsChanged();
  pending.splice(0).forEach((resolve) => resolve());
  await vi.waitFor(() =>
    expect(options().map((option) => option.textContent)).toEqual([
      "Default output folder",
      "new-folder",
      "archive",
    ]),
  );
  expect(options()[2]).toBe(kept);
  mountsChanged();
  const retired = pending.splice(0);
  principalGeneration.update((value) => value + 1);
  expect(options()).toHaveLength(0);
  retired.forEach((resolve) => resolve());
  await Promise.resolve();
  expect(options()).toHaveLength(0);
  pending.splice(0).forEach((resolve) => resolve());
  await vi.waitFor(() => expect(options()).toHaveLength(3));
  dispose();
  hold = false;
  inserted = false;
  store.dispatch({
    command: "node.setValue",
    params: { graphId: "g0", nodeId: "n1", inputId: "mount", value: "offline" },
  });
  fail = true;
  mountsChanged();
  dispose = open();
  await vi.waitFor(() =>
    expect(root.textContent).toContain("Could not load folders"),
  );
  expect(options().some((option) => option.textContent === "archive")).toBe(
    true,
  );
  expect(root.textContent).not.toContain("/private/folder");
  dispose();
  dispose = open();
  expect(options()).toHaveLength(0);
  await vi.waitFor(() =>
    expect(root.textContent).toContain("Could not load folders"),
  );
  fail = false;
  root.querySelector<HTMLButtonElement>('button[aria-label="Retry"]')!.click();
  await vi.waitFor(() => expect(options()).toHaveLength(3));
  expect(options().map((option) => option.textContent)).toEqual([
    "offline Not available",
    "Default output folder",
    "archive",
  ]);
  expect(options()[0]!.getAttribute("data-saved")).toBe("true");
  expect(root.querySelector('[aria-disabled="true"]')).toBeNull();
  expect(store.doc.graphs.g0!.nodes.n1!.values.mount).toBe("offline");
  options()[1]!.click();
  await vi.waitFor(() =>
    expect(store.doc.graphs.g0!.nodes.n1!.values.mount).toBeNull(),
  );
  expect(store.undo()).toBe(true);
  expect(store.doc.graphs.g0!.nodes.n1!.values.mount).toBe("offline");
  dispose();
});

it("renders an editor registered at runtime for a new widget type", () => {
  const registry = createWidgetRegistry();
  const RuntimeEditor = (props: WidgetEditorProps) => (
    <div data-testid="runtime-widget-editor">Editing {props.ed.label}</div>
  );
  expect(registry.editorFor("pack.TIMELINE")).toBeUndefined();
  registry.registerEditor("pack.TIMELINE", RuntimeEditor);

  const tab = {} as Tab;
  const app = {
    widgetRegistry: registry,
    widgetRegistryForTab: () => registry,
  } as unknown as AppState;
  const ed: WidgetEditorState = {
    tab,
    graphId: "g0",
    target: { kind: "input", nodeId: "n0", valueKey: "timeline" },
    label: "Timeline",
    spec: { widgetType: "pack.TIMELINE", options: {} },
    multiline: false,
    rect: { x: 0, y: 0, width: 100, height: 24 },
    initial: null,
  };

  const root = document.createElement("div");
  document.body.append(root);
  const unmount = render(
    () => (
      <WidgetEditor
        app={app}
        ed={ed}
        viewport={() => ({ x: 0, y: 0, scale: 1 })}
        onClose={() => {}}
      />
    ),
    root,
  );

  expect(
    root.querySelector('[data-testid="runtime-widget-editor"]')?.textContent,
  ).toBe("Editing Timeline");
  unmount();
});

it("opens numeric popovers with exact stored text and preserves it on an unchanged commit", async () => {
  const registry = createWidgetRegistry();
  const app = {
    widgetRegistryForTab: () => registry,
    backendsTick: createSignal(0),
  } as unknown as AppState;
  for (const [initial, text] of [
    [0, "0"],
    [25, "25"],
    [0.5019607843137255, "0.5019607843137255"],
    [0.35000000000000003, "0.35000000000000003"],
  ] as const) {
    let value: unknown = initial;
    let closed = false;
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <WidgetEditor
          app={app}
          ed={{
            tab: {} as Tab,
            graphId: "g0",
            label: "Amount",
            target: {
              kind: "local",
              commit: (next) => {
                value = next;
              },
              cancel: () => {},
            },
            spec: {
              widgetType: "FLOAT",
              options: { special: [{ value: 0, label: "off" }] },
              default: 0,
            },
            multiline: false,
            initial,
            rect: { x: 0, y: 0, width: 260, height: 24 },
          }}
          viewport={() => ({ x: 0, y: 0, scale: 1 })}
          onClose={() => {
            closed = true;
          }}
        />
      ),
      root,
    );
    try {
      const input = root.querySelector<HTMLInputElement>("input")!;
      expect(input.value).toBe(text);
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await vi.waitFor(() => expect(closed).toBe(true));
      expect(value).toBe(initial);
    } finally {
      dispose();
      root.remove();
    }
  }
});
