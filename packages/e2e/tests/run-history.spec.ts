/**
 * Durable run-history actions through the production library panel, against
 * a live NATIVE backend's persistent /api/history scope:
 *
 * - a completed native run lands as a durable, stamped record; entry click
 *   is select-only (details + actions), and the explicit 'Open workflow'
 *   action reopens the exact producing document;
 * - 'Delete record' removes the RECORD only: the collection re-pages
 *   without it while the sourceDocument asset bytes survive;
 * - a delete transport failure lands in Problems (history.deleteFailed)
 *   and the record stays;
 * - 'Clear finished' removes finished records immediately, preserving files,
 *   workflows and pending runs.
 *
 * The clear test wipes the ENTIRE local history scope of the target server
 * (that is the feature); runs there are e2e-produced. Requires a NATIVE
 * Dinkster backend serving the dinkster-nodes-dev pack: the driver node
 * lives in the gated dev pack and a plain dinkster-serve does not compose it.
 * Skips loudly when no backend answers. Missing required dev nodes fail.
 */
import {
  expect,
  nativeTest,
  openRailPanel,
  productOption,
  selectProductOption,
  test,
  waitForWorkspaceReady,
  type Locator,
  type Page,
  chooseRunScope,
} from "./fixtures.js";
import { requireBackendNodes } from "./required-nodes.js";

const NATIVE_BACKEND =
  process.env["DINKSTER_NATIVE_BACKEND"] ?? "http://127.0.0.1:8765";
test.use({ seedWorkflows: false });

/** Register the native server as a second backend (no tab targeting yet). */
async function addNativeBackend(page: Page): Promise<void> {
  await page.getByTestId("status-connection").click();
  await page.getByRole("button", { name: "Add machine", exact: true }).click();
  await page.getByTestId("backend-url-input").fill(NATIVE_BACKEND);
  await page.getByTestId("backend-add").click();
}

/**
 * Open a document holding one dev.image.gradient node ('grad') and target
 * ITS tab at the native backend (schema registries are per backend and
 * resolve through the ACTIVE tab's target).
 */
async function openGradientDoc(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument(
      {
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "run-history-e2e",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "root",
            nodes: {
              grad: {
                id: "grad",
                type: "dev.image.gradient",
                values: { width: 8, height: 8 },
              },
            },
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 10,
          },
        },
        view: {
          graphs: { g0: { nodes: { grad: { position: { x: 120, y: 120 }, previewFolded: false } } } },
        },
      } as never,
      "Run History",
    );
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 });
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const tab = window.__dinksterTest!.app.activeTab();
        return (
          tab !== undefined &&
          "status" in tab.store &&
          tab.store.doc.lineage === "run-history-e2e"
        );
      }),
    )
    .toBe(true);
  await selectProductOption(
    page,
    page.getByTestId("tab-target"),
    NATIVE_BACKEND,
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const tab = window.__dinksterTest!.app.activeTab();
        return (
          tab !== undefined &&
          "status" in tab.store &&
          (tab.store.status as { get(): string }).get() === "live" &&
          tab.store.doc.lineage === "run-history-e2e"
        );
      }),
    )
    .toBe(true);
  // Opening a menu snapshots the worker catalog; its initial load invalidates that snapshot.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const app = window.__dinksterTest!.app;
        const tab = app.activeTab();
        return tab === undefined
          ? undefined
          : app.backendForTab(tab).workerCatalog.get().status;
      }),
    )
    .toBe("ready");
  await page.evaluate(() =>
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }),
  );
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          window
            .__dinksterTest!.renderer!.getScene()
            .nodes.find((n) => n.id === "grad")
            ?.layout.rows.some(
              (r) => r.kind === "widget" && r.inputId === "width",
            ),
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

/**
 * Queue the grad node through the context-menu partial-execute item (the
 * graph has no output nodes, so full-scope queue refuses it) and wait for
 * completion. Returns the run's jobId for locating its durable record.
 */
async function queueAndComplete(page: Page): Promise<string> {
  await expect(page.getByTestId("queue-button")).toBeEnabled();
  const before = await page.evaluate(() =>
    [...window.__dinksterTest!.app.store.executions.get().values()].map(
      (execution) => execution.ref.prompt,
    ),
  );
  const p = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!;
    const node = renderer.getScene().nodes.find((item) => item.id === "grad")!;
    const viewport = renderer.getViewport();
    const rect = document
      .querySelector("[data-testid=graph-canvas]")!
      .getBoundingClientRect();
    return {
      x:
        rect.left +
        (node.x + node.layout.width / 2) * viewport.scale +
        viewport.x,
      y:
        rect.top +
        (node.y + node.layout.headerHeight / 2) * viewport.scale +
        viewport.y,
    };
  });
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.locator('[data-item-id="core.node.queueSelection"]').click();
  // Wait on the store, not on the first execution-row: an all-cached rerun
  // completes near-instantly, and with an older completed run in the rail
  // the first row matches 'completed' before the NEW execution registers.
  const newPrompt = (existing: readonly unknown[]) =>
    [...window.__dinksterTest!.app.store.executions.get().values()].find(
      (execution) => !existing.includes(execution.ref.prompt),
    )?.ref.prompt;
  await expect
    .poll(() => page.evaluate(newPrompt, before), { timeout: 10_000 })
    .not.toBe(undefined);
  const prompt = (await page.evaluate(newPrompt, before))!;
  await expect
    .poll(
      () =>
        page.evaluate(
          (target) =>
            [
              ...window.__dinksterTest!.app.store.executions.get().values(),
            ].find((execution) => execution.ref.prompt === target)?.status,
          prompt,
        ),
      { timeout: 30_000 },
    )
    .toBe("completed");
  return prompt;
}

async function durableRecords(): Promise<
  readonly {
    readonly jobId: string;
    readonly state: string;
    readonly executed: number;
    readonly cached: number;
    readonly sourceDocument?: string;
  }[]
> {
  const response = await fetch(
    `${NATIVE_BACKEND}/api/history?scope=local&limit=100`,
  );
  if (!response.ok) return [];
  return (
    (await response.json()) as {
      records: readonly {
        jobId: string;
        state: string;
        executed: number;
        cached: number;
        sourceDocument?: string;
      }[];
    }
  ).records;
}

/** Open backend history in the right-side Runs panel. */
async function openRuns(page: Page): Promise<void> {
  await openRailPanel(page, "Runs");
  await chooseRunScope(page, "all");
}

/** The runs entry whose subtitle is the run's jobId prefix. */
const entryFor = (page: Page, jobId: string) =>
  page
    .getByTestId("collection-entry")
    .filter({ has: page.locator(`[data-job^="${jobId.slice(0, 8)}"]`) });

/** Picks an item from a chosen stored run's "..." menu. */
async function chosenRunMenu(
  page: Page,
  entry: Locator,
  item: "Details" | "Copy details" | "Delete record",
): Promise<void> {
  await entry.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test.beforeEach(async ({ page }, testInfo) => {
  // Probe outside the skip calls: test.skip signals by throwing, so a skip
  // raised inside the try would be swallowed and remapped to 'unreachable'.
  let served: Record<string, unknown> | null = null;
  try {
    const history = await fetch(
      `${NATIVE_BACKEND}/api/history?scope=local&limit=1`,
      { signal: AbortSignal.timeout(2000) },
    );
    if (history.ok) {
      const nodes = await fetch(`${NATIVE_BACKEND}/api/nodes`, {
        signal: AbortSignal.timeout(2000),
      });
      if (nodes.ok)
        served =
          ((await nodes.json()) as { nodes?: Record<string, unknown> }).nodes ??
          {};
    }
  } catch {
    /* unreachable -> served stays null */
  }
  test.skip(
    served === null,
    `no native Dinkster backend reachable at ${NATIVE_BACKEND} (set DINKSTER_NATIVE_BACKEND)`,
  );
  requireBackendNodes(served!, ["dev.image.gradient"], testInfo);
  await page.goto("/");
  await waitForWorkspaceReady(page);
  await addNativeBackend(page);
  await openGradientDoc(page);
});

test("a durable stamped record: click selects, the open action reopens the producing workflow", async ({
  page,
}) => {
  // A gradient size this backend has not run, so the one node runs here
  // rather than coming from cache: the width changes every second, and no
  // other case runs a gradient 3 high.
  const width = 16 + (Math.floor(Date.now() / 1000) % 4000);
  await page.evaluate((width) => {
    const tab = window.__dinksterTest!.app.activeTab()!;
    for (const [inputId, value] of [
      ["width", width],
      ["height", 3],
    ] as const)
      tab.store.dispatch({
        command: "node.setValue",
        params: { graphId: "g0", nodeId: "grad", inputId, value },
      });
  }, width);
  const jobId = await queueAndComplete(page);
  await openRuns(page);
  const entry = entryFor(page, jobId);
  await expect(entry).toHaveCount(1);

  // Click selects and inspects - it must NOT open anything or close the
  // panel (that would make the delete affordance unreachable).
  await entry.click();
  await expect(page.getByTestId("runs-panel")).toBeVisible();
  // Details is a few plain lines; diagnostic values are copied, never shown.
  await chosenRunMenu(page, entry, "Details");
  const details = entry.getByTestId("chosen-run-details");
  await expect(details).toContainText("1 node ran, 0 from cache");
  await expect(details).not.toContainText(jobId);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await chosenRunMenu(page, entry, "Copy details");
  await expect
    .poll(() =>
      page.evaluate(
        async () => JSON.parse(await navigator.clipboard.readText()).jobId,
      ),
    )
    .toBe(jobId);

  // Diverge the live document, then reopen the run: the open action must
  // restore the EXACT producing document. Tab identity is the document
  // lineage, so the reopen replaces the diverged tab rather than adding one.
  await page.evaluate(() => {
    const tab = window
      .__dinksterTest!.app.tabs.get()
      .find((t) => t.id === "run-history-e2e")!;
    (
      tab.store as unknown as {
        dispatch(invocation: { command: string; params: unknown }): {
          ok: boolean;
        };
      }
    ).dispatch({
      command: "node.setValue",
      params: { graphId: "g0", nodeId: "grad", inputId: "width", value: 99 },
    });
  });
  const tabsBefore = await page.evaluate(
    () => window.__dinksterTest!.app.tabs.get().length,
  );
  await entry.getByTestId("chosen-run-open").click();
  await expect(page.getByTestId("runs-panel")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__dinksterTest!.app.activeTab()!.store.doc.graphs["g0"]!.nodes[
            "grad"
          ]!.values["width"],
      ),
    )
    .toBe(width);
  const after = await page.evaluate(() => ({
    tabs: window.__dinksterTest!.app.tabs.get().length,
    type: window.__dinksterTest!.app.activeTab()!.store.doc.graphs["g0"]!.nodes[
      "grad"
    ]!.type,
  }));
  expect(after.tabs).toBe(tabsBefore);
  expect(after.type).toBe("dev.image.gradient");
});

test("a run's row is named after the workflow it was queued under, through a rename and a reload, and keeps its state when none was recorded", async ({
  page,
}) => {
  const jobId = await queueAndComplete(page);
  await expect
    .poll(async () =>
      (await durableRecords()).some((record) => record.jobId === jobId),
    )
    .toBe(true);
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    return app.renameTab(app.activeTabId.get(), "Renamed afterwards");
  });

  await openRailPanel(page, "Runs");
  await chooseRunScope(page, "workflow");
  const row = page
    .getByTestId("runs-panel")
    .getByTestId("execution-row")
    .first();
  await expect(row.locator(".run-row-name")).toHaveText("Run History");
  await expect(
    row.getByRole("button", { name: "More for Run History" }),
  ).toBeVisible();

  await chooseRunScope(page, "all");
  await expect(entryFor(page, jobId).locator(".run-row-name")).toHaveText(
    "Run History",
  );

  // After a reload the run is read back from the engine's record alone.
  await page.reload();
  await waitForWorkspaceReady(page);
  await openRuns(page);
  const stored = entryFor(page, jobId);
  await expect(stored.locator(".run-row-name")).toHaveText("Run History");
  await stored.click();
  await expect(
    stored.getByRole("button", { name: "More for Run History" }),
  ).toBeVisible();

  // A record kept before names were stored keeps its state as its name.
  await page.route("**/api/history?*", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      records: Record<string, unknown>[];
    };
    await route.fulfill({
      response,
      json: {
        ...body,
        records: body.records.map(
          ({ workflowName: _name, ...record }) => record,
        ),
      },
    });
  });
  await page.reload();
  await waitForWorkspaceReady(page);
  await openRuns(page);
  await expect(entryFor(page, jobId).locator(".run-row-name")).toHaveText(
    "Completed run",
  );
});

test("two cached runs collapse into one expandable no-op history row", async ({
  page,
}) => {
  // Give this test a unique workflow digest, warm its engine cache once,
  // then clear only durable records. The next two submissions are both
  // cached while the Runs corpus starts empty and cannot inherit xN rows
  // from a previous invocation.
  await page.evaluate(
    (width) => {
      const tab = window.__dinksterTest!.app.activeTab()!;
      (
        tab.store as unknown as {
          dispatch(invocation: { command: string; params: unknown }): {
            ok: boolean;
          };
        }
      ).dispatch({
        command: "node.setValue",
        params: {
          graphId: "g0",
          nodeId: "grad",
          inputId: "width",
          value: width,
        },
      });
    },
    1000 + Math.floor(Math.random() * 1000),
  );
  const warmJob = await queueAndComplete(page);
  await expect
    .poll(async () =>
      (await durableRecords()).some((record) => record.jobId === warmJob),
    )
    .toBe(true);
  const sourceDocument = (await durableRecords()).find(
    (record) => record.jobId === warmJob,
  )!.sourceDocument!;
  const cleared = await fetch(
    `${NATIVE_BACKEND}/api/history?scope=local&sourceDocument=${encodeURIComponent(sourceDocument)}`,
    { method: "DELETE" },
  );
  expect(cleared.ok).toBe(true);
  await expect
    .poll(
      async () =>
        (await durableRecords()).filter(
          (record) => record.sourceDocument === sourceDocument,
        ).length,
    )
    .toBe(0);
  // Grouping requires the same submitted document revision. The first
  // decoded preview persists its size, so finish that edit before both runs.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0
            ?.nodes.grad?.size !== undefined,
      ),
    )
    .toBe(true);
  const firstJob = await queueAndComplete(page);
  const secondJob = await queueAndComplete(page);
  await expect
    .poll(async () => {
      const tested = (await durableRecords()).filter(
        (record) => record.jobId === firstJob || record.jobId === secondJob,
      );
      return (
        tested.length === 2 &&
        tested.every(
          (record) =>
            record.state === "completed" &&
            record.executed === 0 &&
            record.cached > 0,
        )
      );
    })
    .toBe(true);
  await openRuns(page);

  const grouped = entryFor(page, secondJob);
  await expect(grouped).toHaveCount(1);
  await expect(grouped).toContainText("2 runs");
  await expect(grouped.getByTestId("collection-expand")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await grouped.getByTestId("collection-expand").click();
  await expect(grouped.getByTestId("collection-expand")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator(".collection-entry.collection-child")).toHaveCount(
    2,
  );
  for (const child of await page
    .locator(".collection-entry.collection-child")
    .all()) {
    // A chosen stored row's Details count what ran and what came from cache.
    await child.click();
    await chosenRunMenu(page, child, "Details");
    await expect(child.getByTestId("chosen-run-details")).toContainText(
      /0 nodes ran, [1-9]\d* from cache/,
    );
  }
});

test("Delete record and Clear finished act immediately and preserve assets and pending runs", async ({
  page,
}, info) => {
  const emptied = await fetch(`${NATIVE_BACKEND}/api/history?scope=local`, {
    method: "DELETE",
  });
  expect(emptied.ok).toBe(true);
  await openRuns(page);
  const runs = page.getByTestId("runs-panel");
  const clear = runs.getByTestId("collection-source-action");
  await expect(runs.getByTestId("collection-empty")).toHaveAttribute(
    "data-collection-state",
    "empty",
  );
  await page.screenshot({ path: info.outputPath("empty-history.png") });
  await expect(clear).toHaveCount(0);
  const jobId = await queueAndComplete(page);
  const entry = entryFor(page, jobId);
  await expect(entry).toHaveCount(1);
  await entry.click();
  const sourceDoc = (await durableRecords()).find(
    (record) => record.jobId === jobId,
  )?.sourceDocument;
  expect(sourceDoc).toMatch(/^blake3:[0-9a-f]{64}$/);
  // A saved file is separate from the run record, even when it names that run.
  const savedBytes = new TextEncoder().encode(`Saved output for ${jobId}`);
  const saved = await fetch(
    `${NATIVE_BACKEND}/api/assets?scope=local&name=${encodeURIComponent(`${jobId}.bin`)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: savedBytes,
    },
  );
  expect(saved.ok).toBe(true);
  const savedFile = (await saved.json()) as { asset: { digest: string } };
  // Automatic preview sizing is independent of deleting a run record.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__dinksterTest!.app.activeTab()!.store.doc.view?.graphs?.g0
            ?.nodes?.grad?.size,
      ),
    )
    .toBeDefined();
  const workflow = await page.evaluate(() =>
    JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc),
  );
  const assetUrl = `${NATIVE_BACKEND}/api/assets/${encodeURIComponent(sourceDoc!)}`;
  const before = await fetch(assetUrl);
  expect(before.ok).toBe(true);
  const assetBytes = new Uint8Array(await before.arrayBuffer());

  await entry.getByRole("button", { name: /^More for / }).click();
  await page.screenshot({ path: info.outputPath("run-record-menu.png") });
  await page
    .getByRole("menuitem", { name: "Delete record", exact: true })
    .click();
  await expect(runs.locator(".dinkster-confirmation")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(entry).toHaveCount(0, { timeout: 10_000 });

  // Record-only by contract: the producing document's asset bytes survive.
  const asset = await fetch(assetUrl);
  expect(asset.ok).toBe(true);
  expect(new Uint8Array(await asset.arrayBuffer())).toEqual(assetBytes);
  const output = await fetch(
    `${NATIVE_BACKEND}/api/assets/${encodeURIComponent(savedFile.asset.digest)}?scope=local`,
  );
  expect(output.ok).toBe(true);
  expect(new Uint8Array(await output.arrayBuffer())).toEqual(savedBytes);
  expect(
    await page.evaluate(() =>
      JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc),
    ),
  ).toBe(workflow);
  // And the record itself is durably gone, not just filtered client-side.
  const listing = (await (
    await fetch(`${NATIVE_BACKEND}/api/history?scope=local&limit=100`)
  ).json()) as { records: { jobId: string }[] };
  expect(listing.records.some((r) => r.jobId === jobId)).toBe(false);
  const clearJob = await queueAndComplete(page);
  await expect(entryFor(page, clearJob)).toHaveCount(1);
  // Pending browser executions have no finished history record to remove.
  await page.evaluate((jobId) => {
    const app = window.__dinksterTest!.app;
    const source = [...app.store.executions.get().values()].find(
      (run) => run.ref.prompt === jobId,
    )!;
    const compiled = app.compileTab(app.activeTab()!, {
      kind: "partial",
      targets: [{ instancePath: [], node: "grad" as never }],
    });
    if (!compiled?.ok)
      throw new Error("Pending execution fixture did not compile");
    for (const status of ["queued", "running"] as const) {
      const execution = {
        ...source.ref,
        prompt: `retained-${status}` as typeof source.ref.prompt,
      };
      app.store.register(execution, compiled.artifact, Date.now());
      if (status === "running")
        app.store.apply({
          kind: "started",
          execution,
          timestamp: Date.now() + 1,
        });
    }
  }, clearJob);
  const search = runs.getByTestId("collection-search");
  await search.fill("failed");
  await expect(runs.getByTestId("collection-entry")).toHaveCount(0);
  await expect(clear).toBeEnabled();
  await search.fill("no matching runs");
  await expect(runs.getByTestId("collection-empty")).toHaveAttribute(
    "data-collection-state",
    "no-match",
  );
  await expect(clear).toBeEnabled();
  await page.screenshot({
    path: info.outputPath("filtered-empty-history-enabled.png"),
  });
  await clear.click();
  const question = runs.locator(".dinkster-confirmation");
  await expect(question).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(entryFor(page, clearJob)).toHaveCount(0);
  await expect.poll(durableRecords).toEqual([]);
  await expect(clear).toBeDisabled();
  await search.fill("");
  await expect(runs.getByTestId("collection-empty")).toHaveAttribute(
    "data-collection-state",
    "empty",
  );
  await expect(clear).toHaveCount(0);
  expect(new Uint8Array(await (await fetch(assetUrl)).arrayBuffer())).toEqual(
    assetBytes,
  );
  expect(
    new Uint8Array(
      await (
        await fetch(
          `${NATIVE_BACKEND}/api/assets/${encodeURIComponent(savedFile.asset.digest)}?scope=local`,
        )
      ).arrayBuffer(),
    ),
  ).toEqual(savedBytes);
  expect(
    await page.evaluate(() =>
      JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc),
    ),
  ).toBe(workflow);
  await expect(
    runs.getByTestId("runs-running").getByTestId("execution-row"),
  ).toHaveCount(1);
  await expect(
    runs.getByTestId("runs-queued").getByTestId("execution-row"),
  ).toHaveCount(1);
  await page.screenshot({
    path: info.outputPath("clear-finished-immediate.png"),
  });
  await chooseRunScope(page, "workflow");
  await expect(runs.getByTestId("execution-row")).toHaveCount(2);
});

test("a delete failure lands in Problems and keeps the record", async ({
  page,
}) => {
  const jobId = await queueAndComplete(page);
  await page.route("**/api/history/**", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 500, body: "" })
      : route.fallback(),
  );
  await openRuns(page);
  const entry = entryFor(page, jobId);
  await entry.click();
  await chosenRunMenu(page, entry, "Delete record");
  await expect(entry.locator(".dinkster-confirmation")).toHaveCount(0);
  await expect(entry).toHaveAttribute("aria-selected", "true");
  await openRailPanel(page, "Problems");
  await expect(page.getByTestId("problems-panel")).toContainText(
    "The run record could not be deleted.",
  );
  await openRailPanel(page, "Runs");
  await expect(entry).toHaveCount(1);
  await chooseRunScope(page, "workflow");
  await expect(
    page.getByTestId("runs-panel").getByTestId("execution-row"),
  ).toHaveCount(1);
});

test("switching backends hides stale runs and cannot clear the incoming backend", async ({
  page,
}) => {
  // A second identity for the SAME native server (different host string =>
  // different backend id). Requires a host we know how to alias.
  test.skip(
    !/127\.0\.0\.1|localhost/.test(NATIVE_BACKEND),
    "needs an aliasable backend host",
  );
  const altBackend = NATIVE_BACKEND.includes("127.0.0.1")
    ? NATIVE_BACKEND.replace("127.0.0.1", "localhost")
    : NATIVE_BACKEND.replace("localhost", "127.0.0.1");

  const jobId = await queueAndComplete(page);
  await openRuns(page);
  await expect(entryFor(page, jobId)).toHaveCount(1);

  // Hold the first read for an unknown identity: no previous owner's rows
  // or page-scoped actions may appear while its answer is unavailable.
  let releaseHistory!: () => void;
  const historyReleased = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
  let historyRequested!: () => void;
  const pendingHistory = new Promise<void>((resolve) => {
    historyRequested = resolve;
  });
  await page.route(`${altBackend}/api/history*`, async (route) => {
    historyRequested();
    await historyReleased;
    await route.continue();
  });
  const clearCalls: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "DELETE" && r.url().includes("/api/history"))
      clearCalls.push(r.url());
  });

  // Register without navigating away from Runs, then retarget the tab.
  await page.evaluate((url) => {
    window.__dinksterTest!.app.addBackend(url, undefined, true, "dinkster");
  }, altBackend);
  const target = page.getByTestId("tab-target");
  await target.click();
  await expect(await productOption(page, altBackend)).toBeVisible();
  await target.press("Escape");
  await selectProductOption(page, target, altBackend);

  await pendingHistory;
  const clear = page.getByTestId("collection-source-action");
  await expect(clear).toHaveCount(0);
  await expect(entryFor(page, jobId)).toHaveCount(0);
  expect(clearCalls).toEqual([]);

  // Only the committed replacement page may offer Clear finished.
  releaseHistory();
  await expect(entryFor(page, jobId)).toHaveCount(1);
  await expect(clear).toHaveText("Clear finished");
  await expect(clear).toBeEnabled({ timeout: 10_000 });
  await page.unrouteAll({ behavior: "wait" });
  expect(clearCalls).toEqual([]);
});

test("with a page tab in front Runs shows all workflows, and the earlier choice returns on the workflow tab", async ({
  page,
}) => {
  const jobId = await queueAndComplete(page);
  await page.evaluate(() =>
    (
      window.__dinksterTest!.app.commands.get("workflow.new") as {
        id: string;
        run(): void;
      }
    ).run(),
  );
  await openRailPanel(page, "Runs");
  const scope = page.getByTestId("runs-scope");
  const thisWorkflow = scope.getByRole("radio", {
    name: "This workflow",
    exact: true,
  });
  await chooseRunScope(page, "workflow");
  await expect(page.getByTestId("runs-panel")).toContainText(
    "No runs for this workflow",
  );
  const workflowTab = await page.evaluate(() =>
    window.__dinksterTest!.app.activeTabId.get(),
  );
  const pageTab = await page.evaluate(() => {
    const pages = (
      window.__dinksterTest!.app as unknown as {
        pages: {
          register(page: unknown): unknown;
          open(id: string): { id: string } | undefined;
        };
      }
    ).pages;
    pages.register({
      id: "example",
      title: "Example",
      icon: () => undefined,
      component: () => null,
    });
    return pages.open("example")!.id;
  });
  const showTab = (id: string) =>
    page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), id);

  await expect(scope).toHaveCount(0);
  await expect(entryFor(page, jobId)).toBeVisible();
  await expect(
    page.getByTestId("runs-panel").getByText("No runs for this workflow"),
  ).toHaveCount(0);

  // Back on the workflow, its earlier choice returns; a choice of All workflows also survives the page.
  await showTab(workflowTab);
  await expect(scope).toHaveAttribute("data-selected-id", "workflow");
  await expect(thisWorkflow).toBeEnabled();
  await chooseRunScope(page, "all");
  await showTab(pageTab);
  await expect(scope).toHaveCount(0);
  await expect(entryFor(page, jobId)).toBeVisible();
  await showTab(workflowTab);
  await expect(scope).toHaveAttribute("data-selected-id", "all");
});

nativeTest(
  "clear immediately wipes the whole finished scope with Assets open",
  async ({ page }) => {
    await queueAndComplete(page);
    await page.getByTestId("assets-toggle").click();
    const assets = page.getByTestId("assets-overlay");
    await expect(assets).toBeVisible();
    await assets
      .getByTestId("collection-search")
      .fill("run-history-clear-empty-state");
    await expect(assets.getByTestId("collection-empty")).toBeVisible();
    await openRuns(page);
    await expect(assets).toBeVisible();
    const runs = page.getByTestId("runs-panel");
    await expect(runs.getByTestId("collection-entry").first()).toBeVisible();

    const clear = runs.getByTestId("collection-source-action");
    await expect(clear).toHaveText("Clear finished");
    await clear.click();
    const question = runs.locator(".dinkster-confirmation");
    await expect(question).toHaveCount(0);
    await expect(runs.getByTestId("collection-empty")).toBeVisible({
      timeout: 10_000,
    });
    const listing = (await (
      await fetch(`${NATIVE_BACKEND}/api/history?scope=local&limit=10`)
    ).json()) as { records: unknown[] };
    expect(listing.records).toHaveLength(0);
    await chooseRunScope(page, "workflow");
    await expect(runs.getByTestId("execution-row")).toHaveCount(0);
    await expect(runs).toContainText("No runs for this workflow");
  },
);
