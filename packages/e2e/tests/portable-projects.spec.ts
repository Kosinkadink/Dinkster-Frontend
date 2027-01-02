import { expect, test } from "../visual.js";
import type { WorkflowDocument } from "@dinkster/core";
import { mockEmptyHistory } from "./fixtures.js";

test("portable projects retain unresolved work without an engine and remember only explicit local choices", async ({
  page,
}, testInfo) => {
  const project = {
    id: "portable",
    uid: "12345678-1234-4234-8234-123456789abc",
    name: "Travelling studio",
    created: "2026-01-01T00:00:00Z",
    lastOpenedAt: null as string | null,
    revision: 7,
    deleted: false,
    environment: {
      id: "foreign-machine",
      lastSnapshot: "4",
      lastRunAt: "2026-12-20T12:00:00Z",
    },
  };
  const original = {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage: "portable-workflow",
    root: "g0",
    meta: { description: "Keep my settings" },
    ext: { "future.settings": { nested: ["unchanged", 17, false] } },
    graphs: {
      g0: {
        id: "g0",
        name: "Unresolved workflow",
        nodes: {
          n0: {
            id: "n0",
            type: "missing.special",
            values: { settings: { seed: 41, mode: "precise" } },
          },
        },
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
      },
    },
    view: {
      graphs: { g0: { nodes: { n0: { position: { x: 120, y: 80 } } } } },
    },
  };
  let saved: unknown = original;
  let uploaded: unknown;
  let preference: string | null = null;
  let available = true;
  let bindingWrites = 0;
  let engineStarts = 0;
  let opened = 0;
  let holdOpened = false;
  let releaseOpened: (() => void) | undefined;
  let engineRoot: string | undefined;
  let actualEnvironmentId = "explicit-environment";
  const submissions: Record<string, unknown>[] = [];
  let record = {
    id: "saved",
    scope: "local",
    name: "Unresolved workflow",
    digest: "saved-bytes",
    mediaType: "application/x-dinkster-workflow+json",
    labels: ["workflow"],
    created: 1,
    modified: 1,
    revision: 3,
    project: project.id,
  };
  const roots = ["/stable", "/nightly"];
  let hostKind = "local";
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.addInitScript(
    ({ original }) => {
      localStorage.setItem(
        "dinkster.person.alice.p.portable.openTabs",
        JSON.stringify({
          v: 1,
          active: original.lineage,
          tabs: [
            {
              title: "Unresolved workflow",
              doc: original,
              unsaved: false,
              library: { recordId: "saved", revision: 3, baseUrl: "" },
            },
          ],
        }),
      );
    },
    { original },
  );
  await page.routeWebSocket("**/api/events?*", () => {});
  await page.route("**/supervisor/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/supervisor/projects/portable/installation") {
      if (route.request().method() === "PUT") {
        expect(route.request().postDataJSON()).toEqual({
          root: "/stable",
          revision: 7,
        });
        preference = "stable-id";
        bindingWrites++;
      }
      return route.fulfill({
        json: {
          project,
          preferredEnvironmentId: preference,
          root: preference && available ? "/stable" : null,
          ...(preference && available ? { installationId: preference } : {}),
        },
      });
    }
    if (url.pathname === "/supervisor/engine") {
      engineStarts++;
      engineRoot = route.request().postDataJSON().root;
    }
    if (url.pathname === "/supervisor/installations")
      return route.fulfill({
        json: {
          installations: roots.map((root) => ({
            root,
            name: root === "/stable" ? "Production" : "Nightly experiments",
            installationId: root === "/stable" ? "stable-id" : "nightly-id",
            frontend: { wire: 2, selected: null, available: true },
          })),
        },
      });
    if (url.pathname === "/supervisor/installations/facts")
      return route.fulfill({
        json: { environmentId: actualEnvironmentId, current: 1, host: { kind: hostKind }, build: { version: "0.0.24", channel: "stable" } },
      });
    if (url.pathname === "/supervisor/setup/active")
      return route.fulfill({ json: { activeJob: null } });
    if (url.pathname === "/supervisor/status" || url.pathname === "/supervisor/engine")
      return route.fulfill({
        json: {
          protocol: 1,
          role: "home",
          homeId: "portable-home",
          state: engineRoot ? "ready" : "stopped",
          ...(engineRoot ? { open: { root: engineRoot, engine: "main" } } : {}),
          installations: roots.length,
          projectsFolder: "/projects",
        },
      });
    return route.fulfill({ status: 404, json: { error: "not-found" } });
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/jobs" && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      submissions.push(body);
      return body.expectedEnvironmentId !== actualEnvironmentId
        ? route.fulfill({ status: 409, json: { error: "environment-changed" } })
        : route.fulfill({ status: 202, json: { clientId: body.clientId, jobId: body.jobId, state: "queued" } });
    }
    if (path === "/api/principals")
      return route.fulfill({
        json: [
          { principalId: "alice", kind: "person", categories: {}, self: true },
        ],
      });
    if (path === "/api/projects")
      return route.fulfill({ json: { items: [project], cursor: null } });
    if (path === "/api/projects/portable/opened") {
      expect(route.request().method()).toBe("POST");
      opened++;
      if (holdOpened) await new Promise<void>((resolve) => { releaseOpened = resolve; });
      project.lastOpenedAt = new Date().toISOString();
      return route.fulfill({ json: { project } });
    }
    if (path === "/api/projects/portable")
      return route.fulfill({ json: { project } });
    if (path === "/api/projects/portable/needs")
      return route.fulfill({
        json: { packs: [], extra: [], unknown: [{ scope: "local", id: "saved" }] },
      });
    if (path === "/api/projects/portable/usage")
      return route.fulfill({ json: { outputs: 0, bytes: 0 } });
    if (path === "/api/library")
      return route.fulfill({ json: { records: [record], cursor: null } });
    if (path === "/api/library/saved") {
      if (route.request().method() === "PATCH") {
        expect(route.request().postDataJSON().revision).toBe(record.revision);
        saved = uploaded;
        record = {
          ...record,
          digest: "edited-bytes",
          revision: record.revision + 1,
        };
      }
      return route.fulfill({ json: record });
    }
    if (path === "/api/assets" && route.request().method() === "POST") {
      uploaded = JSON.parse(route.request().postData()!);
      return route.fulfill({ status: 201, json: { digest: "edited-bytes" } });
    }
    if (
      path === "/api/assets/saved-bytes" ||
      path === "/api/assets/edited-bytes"
    )
      return route.fulfill({ json: saved });
    if (path.startsWith("/api/projects/portable/outputs"))
      return route.fulfill({ json: { assets: [], cursor: null } });
    if (path === "/api/nodes")
      return engineRoot ? route.fulfill({ json: {
        schemaVersion: 1, epoch: 1, dinkster: { version: "portable-test", schemaWire: 2 },
        nodes: { "missing.special": { schemaVersion: 2, version: 1, displayName: "Special", outputNode: true, idempotent: false, body: [] } },
      } }) : route.fulfill({
        status: 503,
        json: { error: "engine-not-ready", state: "stopped" },
      });
    return route.fulfill({ status: 404, json: { error: "not-found" } });
  });
  await mockEmptyHistory(page);
  await page.goto("/");
  await expect(page.getByTestId("projects-page")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText("No installation", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("unselected.png") });
  expect(bindingWrites).toBe(0);
  await page.getByTestId("projects-open").click();
  await expect(page.getByTestId("app-shell")).toHaveAttribute(
    "data-view",
    "editor",
  );
  await expect(page.locator(".tab.active")).toContainText(
    "Unresolved workflow",
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc),
    )
    .toEqual(original);
  await expect(page.getByTestId("graph-canvas")).toBeVisible();
  await expect.poll(() => opened).toBe(1);
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__dinksterTest?.renderer?.getScene().nodes.length,
      ),
    )
    .toBe(1);
  const before = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!;
    const node = renderer.getScene().nodes[0]!;
    const viewport = renderer.getViewport();
    const canvas = document
      .querySelector('[data-testid="graph-canvas"]')!
      .getBoundingClientRect();
    return {
      x:
        canvas.x +
        viewport.x +
        (node.x + node.layout.width / 2) * viewport.scale,
      y:
        canvas.y +
        viewport.y +
        (node.y + node.layout.headerHeight / 2) * viewport.scale,
    };
  });
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  await page.mouse.move(before.x + 80, before.y + 40, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs["g0"]!
            .nodes["n0"]!.position,
      ),
    )
    .not.toEqual({ x: 120, y: 80 });
  await page.keyboard.press("Control+s");
  await expect.poll(() => record.revision).toBe(4);
  const edited = saved as WorkflowDocument;
  expect(edited.graphs).toEqual(original.graphs);
  expect(edited.ext).toEqual(original.ext);
  expect(edited.meta).toEqual(original.meta);
  expect(edited.view.graphs["g0"]!.nodes["n0"]!.position).not.toEqual({
    x: 120,
    y: 80,
  });
  await page.screenshot({
    path: testInfo.outputPath("edited-without-engine.png"),
  });
  expect(engineStarts).toBe(0);
  expect(bindingWrites).toBe(0);
  expect(project.environment.id).toBe("foreign-machine");
  await page.locator(".dinkster-project-name").click();
  await page
    .getByRole("menuitem", { name: "All projects", exact: true })
    .click();
  await expect(page.getByTestId("projects-page")).toBeVisible();
  await expect(page.getByRole("option").filter({ hasText: project.name })).toContainText("Opened just now");
  const remember = page.getByRole("button", {
    name: "Save installation",
    exact: true,
  });
  await remember.click();
  await expect(page.getByText("For this project on this computer")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("save-choice.png") });
  await expect(
    page.getByRole("menuitem", { name: "Production", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "Production", exact: true }),
  ).toBeHidden();
  await remember.click();
  await page.getByRole("heading", { name: project.name }).click();
  await expect(
    page.getByRole("menuitem", { name: "Production", exact: true }),
  ).toBeHidden();
  await remember.click();
  await page.getByRole("menuitem", { name: "Production", exact: true }).click();
  await expect.poll(() => bindingWrites).toBe(1);
  await expect(
    page.getByText("stable, 0.0.24", { exact: false }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("remembered.png") });
  expect(engineStarts).toBe(0);
  available = false;
  roots.shift();
  project.lastOpenedAt = new Date(Date.now() - 58 * 60_000).toISOString();
  await page.reload();
  await expect(
    page.getByText("Saved installation unavailable here (stable-id)", {
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("unavailable.png") });
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("option").filter({ hasText: project.name }).click();
  await expect(page.getByRole("button", { name: "Change saved installation" })).toBeVisible();
  await page
    .getByRole("button", { name: "Retry", exact: true })
    .first()
    .click();
  await expect(
    page.getByText("Saved installation unavailable here (stable-id)", {
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("narrow.png") });
  await page.setViewportSize(wide);
  expect(preference).toBe("stable-id");
  expect(bindingWrites).toBe(1);
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(page.locator("#new-project-runs-on")).toHaveText(
    "Choose before running",
  );
  await page.screenshot({ path: testInfo.outputPath("create-unselected.png") });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  holdOpened = true;
  const openWith = page.getByRole("button", { name: "Open with\u2026", exact: true });
  await openWith.click();
  await expect(page.getByText("For this session only")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("session-choice.png") });
  await page.getByRole("menuitem", { name: "Nightly experiments", exact: true }).click();
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-view", "editor");
  await expect(page.getByTestId("queue-button")).toBeEnabled();
  await expect.poll(() => opened).toBe(2);
  await page.locator(".dinkster-project-name").click();
  await page.getByRole("menuitem", { name: "All projects", exact: true }).click();
  await expect(page.getByTestId("projects-page")).toBeVisible();
  const recentlyOpened = page.getByRole("option").filter({ hasText: project.name });
  await expect(recentlyOpened).toContainText("minutes ago");
  releaseOpened!();
  holdOpened = false;
  await expect(recentlyOpened).toContainText("Opened just now");
  await page.screenshot({ path: testInfo.outputPath("run-once-opened-without-restart.png") });
  await page.getByTestId("projects-page").getByRole("button", { name: project.name, exact: true }).click();
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-view", "editor");
  // A fresh open rechecks the unavailable remembered installation, not the
  // previous one-off choice. Running elsewhere still needs an explicit choice.
  await expect(page.getByRole("button", { name: "Select run target", exact: true })).toBeVisible();
  expect(submissions).toEqual([]);
  await page.getByRole("button", { name: "Select run target", exact: true }).click();
  await openWith.click();
  await page.getByRole("menuitem", { name: "Nightly experiments", exact: true }).click();
  await expect(page.getByTestId("queue-button")).toBeEnabled();
  expect(preference).toBe("stable-id");
  expect(bindingWrites).toBe(1);
  actualEnvironmentId = "replacement-environment";
  await page.getByTestId("queue-button").click();
  await expect.poll(() => submissions.length).toBe(1);
  expect(submissions[0]!.expectedEnvironmentId).toBe("explicit-environment");
  await expect(page.getByRole("button", { name: "Select run target", exact: true })).toBeVisible();
  await expect(page.getByText("The run target changed. Reselect an installation before running again.", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("environment-changed.png") });
  await page.getByRole("button", { name: "Select run target", exact: true }).click();
  await openWith.click();
  await page.getByRole("menuitem", { name: "Nightly experiments", exact: true }).click();
  await expect(page.getByTestId("queue-button")).toBeEnabled();
  await page.getByTestId("queue-button").click();
  await expect.poll(() => submissions.length).toBe(2);
  expect(submissions[1]!.expectedEnvironmentId).toBe("replacement-environment");
  expect(preference).toBe("stable-id");
  expect(bindingWrites).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("run-once-reselected.png") });
  available = true;
  roots.unshift("/stable");
  await page.goto("/");
  const projectRow = page.getByRole("option").filter({ hasText: project.name });
  await expect(projectRow).toContainText("Opened");
  await expect(projectRow).not.toContainText("Never opened");
  await page.screenshot({ path: testInfo.outputPath("project-opened-history.png") });
  await projectRow.click();
  const previousOpens = opened;
  await page.getByTestId("projects-open").click();
  await expect(page.getByTestId("queue-button")).toBeEnabled();
  await expect.poll(() => opened).toBe(previousOpens + 1);
  expect(engineRoot).toBe("/stable");

  preference = null;
  roots.pop();
  engineRoot = undefined;
  hostKind = "remote";
  await page.goto("/");
  await projectRow.click();
  await expect(openWith).toBeVisible();
  await expect(page.getByText("No installation", { exact: true })).toBeVisible();
  hostKind = "local";
  await page.goto("/");
  await projectRow.click();
  await expect(page.locator(".dinkster-project-fact").filter({ hasText: "Production" })).toBeVisible();
  await expect(openWith).toHaveCount(0);
  await expect(remember).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("single-local.png") });
  await page.getByTestId("projects-open").click();
  await expect(page.getByTestId("queue-button")).toBeEnabled();
  expect(engineRoot).toBe("/stable");
  expect(bindingWrites).toBe(1);
  expect(submissions).toHaveLength(2);
});
