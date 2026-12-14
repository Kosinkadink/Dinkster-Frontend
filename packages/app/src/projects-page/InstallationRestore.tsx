import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import ArchiveRestore from "lucide-solid/icons/archive-restore";
import X from "lucide-solid/icons/x";
import {
  createPageLoad,
  ProductButton,
  ProductDialog,
  ProductPageLoad,
  ProductPanelMessage,
  ProductSelect,
  ProductTable,
  ProductTableNote,
} from "@dinkster/ui";
import { activeLocale } from "@dinkster/core";
import { fetchRequest, RequestFailure, requestFailure } from "@dinkster/client";
import type { SetupJob } from "../setup-job.js";
import { setupJobActive } from "../setup-job.js";
import { failureMessage, pageLoadFailure } from "../request-failure.js";
import { useAppMessage } from "../locale.js";
import { useSignal } from "../solid-adapter.js";

export interface InstallationRefusal {
  readonly code: string;
  readonly neededBytes?: number;
}

export interface DevelopmentSource {
  readonly kind: "folder" | "git";
  readonly location: string;
  readonly version?: string;
  readonly live?: boolean;
}

export interface DevelopmentSources {
  readonly engine: DevelopmentSource;
  readonly packs: readonly DevelopmentSource[];
  readonly editor: {
    readonly kind: "released" | "folder" | "git" | "dev";
    readonly location?: string;
    readonly version?: string;
  };
}

interface PlanRefusals {
  readonly refusal?: InstallationRefusal | null;
  readonly refusals?: Readonly<Record<string, InstallationRefusal>>;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  onRefusal?: (refused: PlanRefusals) => void,
): Promise<T> {
  try {
    const response = await fetchRequest(`/supervisor/${path}`, {
      ...init,
      cache: "no-store",
    });
    if (!response.ok) {
      if (onRefusal && response.status === 409) {
        const body = await response
          .clone()
          .json()
          .catch(() => undefined);
        if (typeof body?.refusal?.code === "string" || body?.refusals)
          onRefusal(body);
      }
      throw await requestFailure(response, true, { logDetail: true });
    }
    return await response.json();
  } catch (failure) {
    throw new Error(failureMessage(failure), { cause: failure });
  }
}

/** The page observes process-owned work independently of the selected detail or review. */
export function createInstallationJobs(onTerminal: (job: SetupJob) => void) {
  const message = useAppMessage();
  const page = createPageLoad<SetupJob | null>();
  const [changing, setChanging] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [refusal, setRefusal] = createSignal<InstallationRefusal>();
  const [refusals, setRefusals] = createSignal<
    Readonly<Record<string, InstallationRefusal>>
  >({});
  const receiveRefusals = (result: PlanRefusals) => {
    setRefusal(result.refusal ?? undefined);
    setRefusals(result.refusals ?? {});
  };
  const [unresolved, setUnresolved] = createSignal(false);
  let disposed = false;
  let observed = false;
  let discoveryAttempts = 0;
  let previousId: string | undefined;
  const reconciled = new Set<string>();
  const read = async () => {
    const tracked = page.value();
    if (setupJobActive(tracked)) {
      try {
        return await request<SetupJob>(
          `installations/jobs/${encodeURIComponent(tracked!.id)}`,
        );
      } catch (failure) {
        const cause = (failure as Error).cause;
        if (!(cause instanceof RequestFailure) || cause.status !== 404)
          throw failure;
        // The supervisor's process-owned registry can disappear on restart.
        setError((failure as Error).message);
      }
    }
    if (unresolved()) discoveryAttempts--;
    const { activeJob } = await request<{ activeJob: SetupJob | null }>(
      "setup/active",
    );
    if (unresolved()) {
      if (activeJob && activeJob.id !== previousId) {
        setUnresolved(false);
        discoveryAttempts = 0;
      } else if (discoveryAttempts <= 0)
        throw new Error(message("installations.jobs.unresolved"));
    }
    return setupJobActive(activeJob)
      ? request<SetupJob>(
          `installations/jobs/${encodeURIComponent(activeJob!.id)}`,
        )
      : activeJob;
  };
  const refresh = () =>
    page.load(async () => {
      try {
        return await read();
      } catch (failure) {
        if (unresolved()) throw failure;
        throw pageLoadFailure(
          (failure as Error).cause ?? failure,
          message("installations.jobs.readFailed"),
        );
      }
    });
  const blocked = () =>
    changing() ||
    unresolved() ||
    page.pending() ||
    Boolean(page.error()) ||
    setupJobActive(page.value());
  async function start(
    target:
      | {
          readonly operation: "restore" | "remove" | "update";
          readonly planId: string;
        }
      | {
          readonly operation: "update" | "check" | "cleanup";
          readonly root: string;
        }
      | {
          readonly operation: "move";
          readonly root: string;
          readonly destination: string;
        }
      | (DevelopmentSources & {
          readonly operation: "development";
          readonly root: string;
        }),
  ): Promise<boolean> {
    if (blocked()) return false;
    setChanging(true);
    setError(undefined);
    setRefusal(undefined);
    setRefusals({});
    let submitted = false;
    try {
      let planId: string;
      if ("planId" in target) planId = target.planId;
      else {
        const postedPlan =
          target.operation === "move" || target.operation === "development";
        const { operation, ...inputs } = target;
        const review = await request<{
          plan: { id: string } & PlanRefusals;
          activeJob: SetupJob | null;
        }>(
          postedPlan
            ? `installations/${operation}/plan`
            : `installations/${target.operation}?${new URLSearchParams({ root: target.root })}`,
          postedPlan
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(inputs),
              }
            : undefined,
        );
        if (disposed) return false;
        if (setupJobActive(review.activeJob)) {
          await page.load(async () => review.activeJob);
          return false;
        }
        if (
          review.plan.refusal ||
          Object.keys(review.plan.refusals ?? {}).length
        ) {
          receiveRefusals(review.plan);
          return false;
        }
        planId = review.plan.id;
      }
      submitted = true;
      const job = await request<SetupJob>(
        `installations/${target.operation}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ planId }),
        },
        target.operation === "move" ||
          target.operation === "development" ||
          target.operation === "remove"
          ? receiveRefusals
          : undefined,
      );
      if (!disposed) await page.load(async () => job);
      return true;
    } catch (failure) {
      // Discover an ambiguous start; repeating POST would reuse unreviewed authority.
      if (!disposed) {
        const cause = (failure as Error).cause;
        if (
          submitted &&
          (!(cause instanceof RequestFailure) ||
            cause.status === undefined ||
            cause.status >= 500)
        ) {
          previousId = page.value()?.id;
          discoveryAttempts = 8;
          setUnresolved(true);
        }
        await refresh();
        if (!refusal() && !Object.keys(refusals()).length)
          setError(
            target.operation === "restore"
              ? (failure as Error).message
              : message("installations.jobs.failed"),
          );
      }
      return false;
    } finally {
      if (!disposed) setChanging(false);
    }
  }
  async function cancel() {
    const job = page.value();
    if (
      changing() ||
      !job?.operation ||
      job.operation === "setup" ||
      !setupJobActive(job) ||
      job.state === "cancelling"
    )
      return;
    setChanging(true);
    setError(undefined);
    try {
      const result = await request<SetupJob>(
        `installations/jobs/${encodeURIComponent(job.id)}`,
        { method: "DELETE" },
      );
      if (!disposed) await page.load(async () => result);
    } catch (failure) {
      if (!disposed) {
        await refresh();
        setError(
          job.operation === "restore"
            ? (failure as Error).message
            : message("installations.jobs.failed"),
        );
      }
    } finally {
      if (!disposed) setChanging(false);
    }
  }
  createEffect(() => {
    const job = page.value();
    if (job === undefined) return;
    if (
      job?.operation &&
      job.operation !== "setup" &&
      !setupJobActive(job) &&
      !reconciled.has(job.id)
    ) {
      reconciled.add(job.id);
      if (observed) onTerminal(job);
    }
    observed = true;
    if (
      (!setupJobActive(job) && !(unresolved() && discoveryAttempts > 0)) ||
      page.pending() ||
      changing()
    )
      return;
    const timer = setTimeout(() => {
      void refresh();
    }, 750);
    onCleanup(() => clearTimeout(timer));
  });
  onCleanup(() => {
    disposed = true;
  });
  void refresh();
  return {
    page,
    refresh,
    blocked,
    changing,
    unresolved,
    error,
    refusal,
    refusals,
    dismissError: () => setError(undefined),
    start,
    cancel,
  };
}

interface Snapshot {
  readonly engine: { readonly version: string };
  readonly metadata?: Readonly<Record<string, string>>;
}

interface RestorePlan {
  readonly exact: boolean;
  readonly alternatives: readonly {
    readonly planId: string;
    readonly approval: string;
    readonly snapshot: Snapshot;
  }[];
}

interface RestoreCheck {
  readonly plan: RestorePlan;
  readonly now: Snapshot | undefined;
  readonly recorded: Snapshot | undefined;
}

interface Software {
  /** Versions a person recognizes, by piece: Dinkster, the editor, Python, PyTorch and each node pack. */
  readonly pieces: ReadonlyMap<string, string>;
  /** Every other installed Python package. */
  readonly packages: ReadonlyMap<string, string>;
}

const parsed = <T,>(text: string | undefined): T | undefined => {
  try {
    return text === undefined ? undefined : (JSON.parse(text) as T);
  } catch {
    return undefined;
  }
};

function software(snapshot: Snapshot): Software {
  const metadata = snapshot.metadata ?? {};
  const pieces = new Map<string, string>([
    ["dinkster", snapshot.engine.version],
  ]);
  const packages = new Map<string, string>();
  for (const wheel of parsed<{ wheels?: readonly { filename?: unknown }[] }>(
    metadata["installed-wheels.json"],
  )?.wheels ?? []) {
    if (typeof wheel.filename !== "string") continue;
    const [name, version] = wheel.filename.split("-");
    if (name && version)
      packages.set(name.toLowerCase().replaceAll("_", "-"), version);
  }
  const python = parsed<{ python?: unknown }>(
    metadata["base-manifest.json"],
  )?.python;
  for (const [piece, value] of [
    ["editor", packages.get("dinkster-frontend")],
    ["python", python],
    ["pytorch", packages.get("torch")],
  ] as const) {
    if (typeof value === "string") pieces.set(piece, value);
  }
  for (const name of ["dinkster", "dinkster-frontend", "torch"])
    packages.delete(name);
  for (const row of parsed<{
    packs?: readonly { pack?: unknown; version?: unknown }[];
  }>(metadata["dinkster.lock"])?.packs ?? []) {
    if (typeof row.pack !== "string" || typeof row.version !== "string")
      continue;
    pieces.set(`pack:${row.pack}`, row.version);
    packages.delete(row.pack);
  }
  return { pieces, packages };
}

const pieceOrder = ["dinkster", "editor", "python", "pytorch"];
const byVersion = (left: string | undefined, right: string | undefined) =>
  (left ?? "").localeCompare(right ?? "", undefined, { numeric: true });

interface Change {
  readonly key: string;
  readonly now: string | undefined;
  readonly after: string | undefined;
  /** The recorded version that is no longer available and is replaced. */
  readonly gone?: string | undefined;
  readonly packages?: number;
}

export function InstallationRestore(props: {
  readonly root: string;
  readonly name: string;
  readonly entry: number;
  readonly time: string;
  readonly jobs: ReturnType<typeof createInstallationJobs>;
  readonly onDismiss: () => void;
}) {
  const message = useAppMessage();
  const locale = useSignal(activeLocale);
  const page = createPageLoad<RestoreCheck>();
  const [choice, setChoice] = createSignal("");
  const [outcome, setOutcome] = createSignal<
    "refused" | "changed" | "unconfirmed"
  >();
  const read = async (): Promise<RestoreCheck> => {
    const root = new URLSearchParams({ root: props.root });
    try {
      const [{ plan }, record] = await Promise.all([
        request<{ plan: RestorePlan }>(
          `installations/restore?${new URLSearchParams({ root: props.root, entry: String(props.entry) })}`,
        ),
        request<{
          current: number | null;
          history: readonly {
            id: number;
            kind?: string;
            generation: number;
            snapshot: Snapshot;
          }[];
        }>(`installations/history?${root}`),
      ]);
      return {
        plan,
        now: record.history.find(
          (entry) =>
            entry.kind !== "import" && entry.generation === record.current,
        )?.snapshot,
        recorded: record.history.find((entry) => entry.id === props.entry)
          ?.snapshot,
      };
    } catch (failure) {
      throw pageLoadFailure(
        (failure as Error).cause ?? failure,
        message("installations.restore.readFailed"),
      );
    }
  };
  const view = createMemo(() => {
    const check = page.value();
    if (!check) return undefined;
    const now = check.now && software(check.now);
    const recorded = check.recorded && software(check.recorded);
    const alternatives = check.plan.alternatives.map((alternative) => ({
      alternative,
      software: software(alternative.snapshot),
    }));
    const keys = [
      ...new Set(
        [now, recorded, ...alternatives.map((row) => row.software)].flatMap(
          (side) => (side ? [...side.pieces.keys()] : []),
        ),
      ),
    ].sort((left, right) => {
      const rank = (key: string) =>
        key.startsWith("pack:") ? pieceOrder.length : pieceOrder.indexOf(key);
      return rank(left) - rank(right) || left.localeCompare(right);
    });
    // Each replacement is a whole installation; the choice sits on the first piece where they differ.
    const varying = keys.filter(
      (key) =>
        new Set(alternatives.map((row) => row.software.pieces.get(key))).size >
        1,
    );
    const choiceKey = varying[0];
    if (choiceKey)
      alternatives.sort((left, right) =>
        byVersion(
          left.software.pieces.get(choiceKey),
          right.software.pieces.get(choiceKey),
        ),
      );
    return { check, now, recorded, alternatives, keys, varying, choiceKey };
  });
  createEffect(() => {
    setChoice(view()?.alternatives[0]?.alternative.planId ?? "");
  });
  const selected = () =>
    view()?.alternatives.find((row) => row.alternative.planId === choice());
  const value = (version: string | undefined, known: boolean) =>
    version ??
    message(
      known
        ? "installations.restore.notInstalled"
        : "installations.restore.unknown",
    );
  const changes = createMemo((): readonly Change[] => {
    const current = view();
    const after = selected();
    if (!current || !after) return [];
    const rows: Change[] = current.keys.flatMap((key) => {
      const now = current.now?.pieces.get(key);
      const next = after.software.pieces.get(key);
      const recorded = current.recorded?.pieces.get(key);
      const gone =
        !current.check.plan.exact && recorded !== undefined && recorded !== next
          ? recorded
          : undefined;
      return now === next && key !== current.choiceKey && !gone
        ? []
        : [{ key, now, after: next, gone }];
    });
    const names = new Set([
      ...(current.now?.packages.keys() ?? []),
      ...after.software.packages.keys(),
    ]);
    const packages = [...names].filter(
      (name) =>
        current.now?.packages.get(name) !== after.software.packages.get(name),
    ).length;
    return packages
      ? [...rows, { key: "other", now: undefined, after: undefined, packages }]
      : rows;
  });
  const pieceName = (key: string) => {
    if (!key.startsWith("pack:"))
      return message(`installations.restore.piece.${key}`);
    const words = key
      .slice("pack:".length)
      .replace(/^dinkster-/, "")
      .replaceAll("-", " ");
    return message("installations.restore.piece.pack", {
      name: words.charAt(0).toUpperCase() + words.slice(1),
    });
  };
  const restorable = () =>
    Boolean(view()?.alternatives.length && changes().length);
  const disabled = () =>
    !restorable() ||
    !selected() ||
    page.pending() ||
    Boolean(page.error()) ||
    props.jobs.changing() ||
    props.jobs.blocked();
  let before: string | undefined;
  const started = () => {
    const job = props.jobs.page.value();
    return (
      job?.operation === "restore" &&
      job.root === props.root &&
      job.id !== before
    );
  };
  createEffect(() => {
    if (outcome() === "unconfirmed" && started()) props.onDismiss();
  });
  const restore = async () => {
    const alternative = selected()?.alternative;
    if (!alternative || disabled()) return;
    const reviewed = page
      .value()!
      .plan.alternatives.map((row) => row.approval)
      .join();
    before = props.jobs.page.value()?.id;
    setOutcome(undefined);
    if (
      await props.jobs.start({
        operation: "restore",
        planId: alternative.planId,
      })
    )
      return props.onDismiss();
    // An unanswered start may still have begun; only the page's job discovery can tell.
    const unconfirmed = props.jobs.unresolved();
    props.jobs.dismissError();
    if (started()) return props.onDismiss();
    await page.load(read);
    if (started()) return props.onDismiss();
    const current = page.value();
    if (page.error() || !current) return;
    setOutcome(
      unconfirmed
        ? "unconfirmed"
        : current.plan.alternatives.map((row) => row.approval).join() ===
            reviewed
          ? "refused"
          : "changed",
    );
  };
  void page.load(read);
  const [projects, setProjects] = createSignal<number | null>(null);
  void request<{ projects: number | null }>(
    `installations/usage?${new URLSearchParams({ root: props.root })}`,
  ).then(
    (usage) => setProjects(usage.projects),
    () => undefined,
  );
  const time = () =>
    new Date(props.time).toLocaleString(locale().tag, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const button = () => (
    <ProductButton
      icon={ArchiveRestore}
      fill="solid"
      disabled={disabled()}
      onClick={() => {
        void restore();
      }}
    >
      {message("installations.restore.apply")}
    </ProductButton>
  );
  return (
    <ProductDialog
      title={message("installations.restore.dialogTitle", { time: time() })}
      pending={props.jobs.changing()}
      onDismiss={props.onDismiss}
      growth="down"
      action={!view() || restorable() ? button() : undefined}
    >
      <p class="dinkster-description">
        {projects() === null
          ? message("installations.restore.explanation", { name: props.name })
          : message("installations.restore.explanationUsed", {
              name: props.name,
              count: projects()!,
            })}
      </p>
      <Show
        when={!page.error() && !page.pending() && restorable() && outcome()}
      >
        {(line) => (
          <ProductPanelMessage
            tone="error"
            message={message(`installations.restore.outcome.${line()}`)}
          />
        )}
      </Show>
      <ProductPageLoad
        page={page}
        read={read}
        loadingLabel={message("installations.restore.loading")}
      >
        {() => (
          <Show
            when={view()?.alternatives.length}
            fallback={
              <ProductPanelMessage
                tone="error"
                message={message("installations.restore.unavailable")}
              />
            }
          >
            <Show
              when={changes().length}
              fallback={
                <p class="dinkster-description">
                  {message("installations.restore.same")}
                </p>
              }
            >
              <ProductTable
                variant="quiet"
                label={message("installations.restore.changes")}
                rows={changes()}
                columns={[
                  {
                    label: message("installations.restore.software"),
                    cell: (row) => (
                      <>
                        {row.key === "other"
                          ? message("installations.restore.piece.other")
                          : pieceName(row.key)}
                        <Show when={row.gone}>
                          {(gone) => (
                            <ProductTableNote tone="warning">
                              {message("installations.restore.gone", {
                                version: gone(),
                              })}
                            </ProductTableNote>
                          )}
                        </Show>
                      </>
                    ),
                  },
                  {
                    label: message("installations.restore.now"),
                    cell: (row) =>
                      row.key === "other"
                        ? undefined
                        : value(row.now, Boolean(view()?.now)),
                  },
                  {
                    label: message("installations.restore.after"),
                    cell: (row) =>
                      row.key === "other" ? (
                        message("installations.restore.packages", {
                          count: row.packages ?? 0,
                        })
                      ) : (
                        <Show
                          when={
                            row.key === view()?.choiceKey &&
                            view()!.alternatives.length > 1
                          }
                          fallback={value(row.after, true)}
                        >
                          <ProductSelect
                            aria-label={message(
                              "installations.restore.choose",
                              { name: pieceName(row.key) },
                            )}
                            value={choice()}
                            disabled={page.pending() || props.jobs.changing()}
                            onChange={setChoice}
                            options={view()!.alternatives.map(
                              (option, _, all) => {
                                const [first, ...rest] = view()!.varying.map(
                                  (key) =>
                                    value(
                                      option.software.pieces.get(key),
                                      true,
                                    ),
                                );
                                const shared = all.some(
                                  (other) =>
                                    other !== option &&
                                    value(
                                      other.software.pieces.get(
                                        view()!.choiceKey!,
                                      ),
                                      true,
                                    ) === first,
                                );
                                return {
                                  value: option.alternative.planId,
                                  label:
                                    shared && rest.length
                                      ? `${first} (${rest.join(", ")})`
                                      : first!,
                                };
                              },
                            )}
                          />
                        </Show>
                      ),
                  },
                ]}
              />
            </Show>
          </Show>
        )}
      </ProductPageLoad>
      <Show when={view() && !restorable()}>
        <div class="dinkster-dialog-actions">
          <ProductButton
            icon={X}
            disabled={props.jobs.changing()}
            onClick={props.onDismiss}
          >
            {message("common.cancel")}
          </ProductButton>
        </div>
      </Show>
    </ProductDialog>
  );
}
