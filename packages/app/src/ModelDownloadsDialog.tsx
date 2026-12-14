import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import type { LucideIcon } from "lucide-solid";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Download from "lucide-solid/icons/download";
import Square from "lucide-solid/icons/square";
import Folder from "lucide-solid/icons/folder";
import Eye from "lucide-solid/icons/eye";
import LogIn from "lucide-solid/icons/log-in";
import Play from "lucide-solid/icons/play";
import Link from "lucide-solid/icons/link";
import Locate from "lucide-solid/icons/locate";
import ExternalLink from "lucide-solid/icons/external-link";
import ListChecks from "lucide-solid/icons/list-checks";
import Check from "lucide-solid/icons/check";
import { formatByteProgress, formatByteSize } from "@dinkster/core";
import {
  copyText,
  createPageLoad,
  ProductButton,
  ProductDialog,
  ProductFacts,
  ProductField,
  ProductModelDownloads,
  ProductRadio,
  ProductTextInput,
  ProductToast,
  type ProductModelDownloadRow,
} from "@dinkster/ui";
import type { ModelSettingsState } from "@dinkster/client";
import type {
  AssetConsentRequest,
  ModelConsentState,
} from "./dialog-requests.js";
import { retainStoreInvalidation } from "./data-invalidation.js";
import { engineModelSettingsRead } from "./engine-reads.js";
import { useAppMessage, useModelKindLabel } from "./locale.js";
import { ModelProvider } from "./ModelProvider.js";
import { ModelLicenseFacts } from "./ModelLicenseFacts.js";
import { modelDownloadTotals } from "./model-downloads.js";
import { useSignal } from "./solid-adapter.js";

const keyOf = (row: ModelConsentState): string =>
  JSON.stringify([
    row.requirement.name,
    row.requirement.kind,
    row.requirement.asset?.digest,
  ]);
const folderLabel = (parent: string | undefined, root: string | undefined) =>
  parent &&
  root &&
  (parent.startsWith(root + "/") || parent.startsWith(root + "\\"))
    ? parent.slice(root.length + 1)
    : parent;

function ModelSourceChoices(props: {
  readonly sources: readonly string[];
  readonly name: string;
  readonly check: (source: string) => void;
}) {
  const message = useAppMessage();
  const [source, setSource] = createSignal("");
  return (
    <div class="dinkster-model-download-source">
      <For each={props.sources}>
        {(url) => (
          <ProductRadio
            name={props.name}
            label={url}
            checked={source() === url}
            onChange={() => setSource(url)}
          />
        )}
      </For>
      <div class="dinkster-model-download-source-check">
        <ProductField label={message("modelDownloads.pasteSource")}>
          {(attributes) => (
            <ProductTextInput
              id={attributes.id}
              type="url"
              value={source()}
              onInput={(event) => setSource(event.currentTarget.value)}
            />
          )}
        </ProductField>
        <ProductButton
          icon={RotateCw}
          disabled={!source()}
          onClick={() => props.check(source())}
        >
          {message("common.refresh")}
        </ProductButton>
      </div>
    </div>
  );
}

export function ModelDownloadsDialog(props: {
  readonly request: AssetConsentRequest;
  readonly onClose: () => void;
}) {
  const message = useAppMessage();
  const settingsPage = createPageLoad<ModelSettingsState | undefined>();
  const settings = createMemo(settingsPage.value);
  const settingsConnection = createMemo(
    () => props.request.modelSettingsConnection,
  );
  const settingsOwner = createMemo(() => {
    const connection = settingsConnection();
    const principal = connection?.principalGeneration;
    return {
      connection,
      principal: principal ? useSignal(principal) : () => 0,
    };
  });
  createEffect(() => {
    const owner = settingsOwner();
    const connection = owner.connection;
    owner.principal();
    if (typeof connection?.fetchModelSettings !== "function") {
      void settingsPage.load(async () => undefined, { retainValue: false });
      return;
    }
    const target = connection as typeof connection & {
      fetchModelSettings: NonNullable<typeof connection.fetchModelSettings>;
    };
    onCleanup(retainStoreInvalidation(target));
    const read = engineModelSettingsRead(target);
    untrack(() => {
      void settingsPage.load(read, { loading: false });
    });
  });
  const [unchecked, setUnchecked] = createSignal<ReadonlySet<string>>(
    new Set(),
  );
  const [sourceOpen, setSourceOpen] = createSignal<ReadonlySet<string>>(
    new Set(),
  );
  const [signInOpen, setSignInOpen] = createSignal<ReadonlySet<string>>(
    new Set(),
  );
  const [copied, setCopied] = createSignal<{ message: string }>();
  let live = true;
  onCleanup(() => {
    live = false;
  });
  const panels = new Map<string, JSX.Element>();
  const disposePanels: (() => void)[] = [];
  onCleanup(() => disposePanels.forEach((dispose) => dispose()));
  const models = () => props.request.models ?? [];
  const selections = () =>
    models()
      .map(
        (row) =>
          row.job ??
          (row.plan?.status === "consent-required" ? row.plan : undefined),
      )
      .filter((selection) => selection !== undefined);
  const locations = () =>
    settings()?.locations.filter(
      (location) =>
        location.mode === "readwrite" &&
        location.enabled &&
        location.active &&
        models().every(
          (row) => !location.kind || location.kind === row.requirement.kind,
        ),
    ) ?? [];
  const locationId = () => {
    if (props.request.modelDownloadLocation !== undefined)
      return props.request.modelDownloadLocation;
    const planned = models().flatMap((row) =>
      !row.job && row.plan?.status === "consent-required" ? [row.plan] : [],
    );
    const current = planned.length ? planned : selections();
    return (
      locations().find(
        (location) =>
          current.length > 0 &&
          current.every((selection) =>
            location.mounts.includes(selection.mount),
          ),
      )?.id ??
      (current.length ? "" : (settings()?.settings.downloadLocation ?? ""))
    );
  };
  const location = () => locations().find((entry) => entry.id === locationId());
  const copyIdentity = async (revision: string, checksum: string) => {
    await copyText(`Revision: ${revision}\nSHA-256: ${checksum}`);
    if (live) setCopied({ message: message("modelDownloads.copied") });
  };
  const kindLabel = useModelKindLabel();
  const indexOf = (key: string) =>
    models().findIndex((row) => keyOf(row) === key);
  const review = (key: string) => {
    const index = indexOf(key);
    if (index >= 0) void props.request.reviewModel?.(index);
  };
  createEffect(() => {
    const rows = models();
    for (const [index, row] of rows.entries()) {
      if (
        !row.pending &&
        !row.plan &&
        !row.job &&
        !row.error &&
        !row.interrupted
      )
        untrack(() => {
          void props.request.reviewModel?.(index);
        });
    }
  });
  const details = (key: string): JSX.Element => {
    if (!panels.has(key))
      panels.set(
        key,
        createRoot((dispose) => {
          disposePanels.push(dispose);
          return (
            <>
              <Show when={sourceOpen().has(key)}>
                <ModelSourceChoices
                  name={key}
                  sources={(() => {
                    const plan = models()[indexOf(key)]?.plan;
                    return plan?.status === "picker-required"
                      ? plan.sources
                      : [];
                  })()}
                  check={(source) => {
                    props.request.selectModelSource?.(indexOf(key), source);
                    review(key);
                  }}
                />
              </Show>
              <Show
                when={signInOpen().has(key) && props.request.providerConnection}
              >
                {(connection) => (
                  <ModelProvider
                    connection={connection()}
                    {...(props.request.providerBackendUrl === undefined
                      ? {}
                      : { backendUrl: props.request.providerBackendUrl })}
                    onChanged={() => props.request.providerChanged?.()}
                  />
                )}
              </Show>
            </>
          );
        }),
      );
    return panels.get(key);
  };
  const rows = createMemo(() =>
    models().map((row, index): ProductModelDownloadRow => {
      const key = keyOf(row);
      const plan = row.plan;
      const job = row.job;
      const selection =
        job ?? (plan?.status === "consent-required" ? plan : undefined);
      const size = selection?.size ?? row.requirement.asset?.size;
      const metadata = [
        !selection && kindLabel(row.requirement.kind),
        size !== undefined && formatByteSize(size),
        selection &&
          (selection.provider === "huggingface" ? "Hugging Face" : "Civitai"),
        job?.status === "completed" &&
          job.reused &&
          message("modelDownloads.reused"),
      ]
        .filter(Boolean)
        .join(" - ");
      const parent = selection?.destination.replace(/[\\/][^\\/]*$/, "");
      const root =
        selection &&
        locations()
          .find(
            (location) =>
              location.id === locationId() &&
              location.mounts.includes(selection.mount),
          )
          ?.path.replace(/[\\/]+$/, "");
      const folder = folderLabel(parent, root);
      const base = {
        id: key,
        name: row.requirement.name,
        metadata,
        ...(folder ? { folder } : {}),
      };
      const action = (
        label: string,
        onClick: () => void,
        icon: LucideIcon,
      ) => ({ label: message(label), icon, disabled: row.pending, onClick });
      const retry = {
        ...action("modelDownloads.tryAgain", () => review(key), RotateCw),
        pending: row.pending,
      };
      if (
        row.error ||
        row.interrupted ||
        job?.status === "failed" ||
        job?.status === "cancelled"
      )
        return {
          ...base,
          state: "failed",
          reason: row.error ?? job?.error ?? message("modelDownloads.stopped"),
          action: retry,
        };
      if (job?.status === "completed" || plan?.status === "local")
        return {
          ...base,
          state: "ready",
          readyLabel: message("modelDownloads.ready"),
        };
      if (
        row.queued ||
        (job && !["completed", "failed", "cancelled"].includes(job.status))
      ) {
        const waiting = row.queued && !job;
        const checking =
          job &&
          ![
            "starting",
            "checking-existing",
            "downloading",
            "cancelling",
          ].includes(job.status);
        return {
          ...base,
          state: waiting ? "waiting" : checking ? "checking" : "downloading",
          progressLabel: message(
            waiting
              ? "modelDownloads.waiting"
              : checking
                ? "modelDownloads.checking"
                : "modelDownloads.downloading",
            formatByteProgress(job?.received ?? 0, job?.size ?? 0),
          ),
          ...(!waiting && !checking && job?.size
            ? { progress: job.received / job.size }
            : {}),
          ...(!checking
            ? {
                stop: action(
                  "modelDownloads.stop",
                  () => {
                    void props.request.cancelModel?.(index);
                  },
                  Square,
                ),
              }
            : {}),
        };
      }
      if (
        plan?.status === "consent-required" &&
        plan.licenseDecision &&
        !plan.licenseDecision.permitted
      )
        return {
          ...base,
          state: "needs",
          reason: message("modelLicenses.refusedOne"),
          details: (
            <div class="dinkster-model-download-facts">
              <ProductFacts
                label={row.requirement.name}
                items={[
                  {
                    label: message("modelDownloads.from"),
                    value: message("modelDownloads.repository", {
                      repo: plan.repo,
                      host:
                        plan.provider === "huggingface"
                          ? "Hugging Face"
                          : "Civitai",
                    }),
                  },
                  {
                    label: message("modelDownloads.license"),
                    value: plan.license,
                  },
                  {
                    label: message("modelLicenses.title"),
                    value: (
                      <ModelLicenseFacts
                        decision={plan.licenseDecision}
                        sourceDetails={false}
                      />
                    ),
                  },
                  {
                    label: message("modelDownloads.file"),
                    value: plan.destination,
                  },
                ]}
              />
            </div>
          ),
        };
      if (plan?.status === "consent-required")
        return {
          ...base,
          state: "available",
          selected: !unchecked().has(key),
          onSelect: (checked) =>
            setUnchecked((current) => {
              const next = new Set(current);
              if (checked) next.delete(key);
              else next.add(key);
              return next;
            }),
          detailsLabel: message("modelDownloads.details", {
            name: row.requirement.name,
          }),
          facts: [
            {
              label: message("modelDownloads.from"),
              value: message("modelDownloads.repository", {
                repo: plan.repo,
                host:
                  plan.provider === "huggingface" ? "Hugging Face" : "Civitai",
              }),
            },
            { label: message("modelDownloads.license"), value: plan.license },
            ...(plan.licenseDecision
              ? [
                  {
                    label: message("modelLicenses.title"),
                    value: (
                      <ModelLicenseFacts
                        decision={plan.licenseDecision}
                        sourceDetails={false}
                      />
                    ),
                  },
                ]
              : []),
            { label: message("modelDownloads.file"), value: plan.destination },
          ],
          factsAction: {
            label: message("modelDownloads.copyIdentity"),
            copy: () => copyIdentity(plan.revision, plan.sha256),
          },
        };
      if (!plan)
        return {
          ...base,
          state: "checking",
          progressLabel: message("modelDownloads.lookingUp"),
        };
      switch (plan.status) {
        case "picker-required":
          return {
            ...base,
            state: "needs",
            reason: message(
              plan.sources.length
                ? "modelDownloads.multipleSources"
                : "modelDownloads.noSource",
            ),
            action: action(
              "modelDownloads.chooseSource",
              () => setSourceOpen((current) => new Set(current).add(key)),
              Link,
            ),
            details: details(key),
          };
        case "destination-required":
          return {
            ...base,
            state: "needs",
            reason: message("modelDownloads.noFolder"),
            action: action(
              "modelDownloads.chooseFolder",
              () => props.request.locateModel?.(index),
              Folder,
            ),
          };
        case "duplicate":
          return {
            ...base,
            state: "needs",
            reason: message("modelDownloads.duplicate"),
            action: action(
              "modelDownloads.chooseOnNode",
              () => props.request.locateModel?.(index),
              Locate,
            ),
          };
        case "folder-disabled":
          return {
            ...base,
            state: "needs",
            reason: (() => {
              const folder = settings()?.locations.find(
                (location) => location.id === plan.disabledLocations[0],
              );
              return folder
                ? message("modelDownloads.alreadyIn", { folder: folder.path })
                : plan.detail;
            })(),
            action: {
              ...action(
                "modelDownloads.useFolder",
                () => {
                  void props.request.enableModelLocation?.(
                    index,
                    plan.disabledLocations[0]!,
                  );
                },
                Folder,
              ),
              disabled: row.pending || plan.disabledLocations.length === 0,
            },
          };
        case "model-hidden":
          return {
            ...base,
            state: "needs",
            reason: message("modelDownloads.hidden"),
            action: action(
              "modelDownloads.show",
              () => {
                void props.request.showModel?.(index);
              },
              Eye,
            ),
          };
        case "credential-required":
          return {
            ...base,
            state: "needs",
            reason: message("modelDownloads.notSignedIn"),
            action: action(
              "modelDownloads.signIn",
              () => setSignInOpen((current) => new Set(current).add(key)),
              LogIn,
            ),
            details: details(key),
          };
        case "provider-grant-required":
        case "civitai-access-required": {
          const host =
            plan.status === "civitai-access-required" ||
            plan.provider === "civitai"
              ? "Civitai"
              : "Hugging Face";
          let source: URL | undefined;
          try {
            source = new URL(plan.source ?? row.source ?? "");
          } catch {
            /* No provider page was reported. */
          }
          const safe =
            source?.protocol === "https:" &&
            !source.username &&
            !source.password &&
            [
              "huggingface.co",
              "www.huggingface.co",
              "civitai.com",
              "www.civitai.com",
            ].includes(source.hostname);
          return {
            ...base,
            state: "needs",
            reason: message("modelDownloads.noAccess", { host }),
            action: {
              label: message("modelDownloads.openHost", { host }),
              icon: ExternalLink,
              disabled: row.pending || !safe,
              onClick: () => {
                if (safe)
                  window.open(source!.href, "_blank", "noopener,noreferrer");
              },
            },
          };
        }
      }
    }),
  );
  const selectable = () => rows().filter((row) => row.state === "available");
  const selected = () =>
    models().filter(
      (row) =>
        !unchecked().has(keyOf(row)) &&
        selectable().some((entry) => entry.id === keyOf(row)),
    );
  const allSelected = () => selectable().every((row) => row.selected);
  const totals = () => modelDownloadTotals(selected());
  const ready = () =>
    models().length > 0 &&
    models().every(
      (row) =>
        !row.pending &&
        (row.plan?.status === "local" || row.job?.status === "completed"),
    );
  const active = () =>
    models().some(
      (row) =>
        row.queued ||
        (row.job &&
          !["completed", "failed", "cancelled"].includes(row.job.status)),
    );
  const footer = () => {
    if (active()) return message("modelDownloads.keepGoing");
    const total = totals();
    if (!total.count)
      return rows().some((row) => row.state === "needs")
        ? message("modelDownloads.nothing")
        : "";
    const space = location()?.space;
    const linked =
      total.shortage &&
      space?.status === "available" &&
      total.shortage.filesystem !== space.filesystem;
    const key = total.insufficient
      ? linked
        ? locations().length > 1
          ? "modelDownloads.insufficientLinkedOtherLocation"
          : "modelDownloads.insufficientLinked"
        : locations().length > 1
          ? "modelDownloads.insufficientOtherLocation"
          : "modelDownloads.insufficient"
      : "modelDownloads.total";
    return message(key, {
      folder:
        folderLabel(
          total.shortage?.folder,
          location()?.path.replace(/[\\/]+$/, ""),
        ) ?? "",
      size: formatByteSize(total.shortage?.bytes ?? total.bytes),
      free: formatByteSize(total.shortage?.freeBytes ?? total.freeBytes ?? 0),
    });
  };
  const remaining = () => rows().filter((row) => row.state !== "ready").length;
  const focusedRow = createMemo(() =>
    props.request.focusedModel &&
    models().every(
      (row) =>
        !row.pending &&
        (row.plan !== undefined ||
          row.job !== undefined ||
          row.error !== undefined),
    )
      ? keyOf({ requirement: props.request.focusedModel, pending: false })
      : undefined,
  );
  return (
    <ProductDialog
      title={message("modelDownloads.title")}
      onDismiss={props.onClose}
      size="wide"
    >
      <ProductModelDownloads
        listLabel={message("modelDownloads.list")}
        destination={{
          label: message("modelDownloads.saveTo"),
          selectedId: locationId(),
          emptyLabel: message("modelDownloads.chooseFolder"),
          ...(!settings() && settingsConnection()?.fetchModelSettings
            ? {
                status: {
                  label: message(
                    settingsPage.error()
                      ? "modelDownloads.destinationFailed"
                      : "modelDownloads.destinationReading",
                  ),
                  ...(settingsPage.error()
                    ? {
                        retry: {
                          label: message("modelDownloads.tryAgain"),
                          icon: RotateCw,
                          pending: settingsPage.pending(),
                          onClick: () => {
                            const connection = settingsConnection();
                            if (
                              typeof connection?.fetchModelSettings !==
                              "function"
                            )
                              return;
                            const target = connection as typeof connection & {
                              fetchModelSettings: NonNullable<
                                typeof connection.fetchModelSettings
                              >;
                            };
                            void settingsPage.load(
                              engineModelSettingsRead(target),
                              { loading: false },
                            );
                          },
                        },
                      }
                    : {}),
                },
              }
            : {}),
          freeSpace: (() => {
            const observed = location()?.space;
            const space =
              observed?.status === "available" ? observed.freeBytes : undefined;
            return space === undefined
              ? message("modelDownloads.spaceUnknown")
              : message("modelDownloads.free", { size: formatByteSize(space) });
          })(),
          locations: locations().map((location) => ({
            id: location.id,
            name: location.id,
            path: location.path,
            freeSpace:
              location.space?.status === "available"
                ? message("modelDownloads.free", {
                    size: formatByteSize(location.space.freeBytes),
                  })
                : message("modelDownloads.spaceUnknown"),
          })),
          onSelect: (location) => {
            void props.request.selectModelLocation?.(location);
          },
        }}
        notice={
          <ProductToast
            notification={copied()}
            onDismiss={() => setCopied(undefined)}
          />
        }
        summary={message(
          ready()
            ? "modelDownloads.summaryReady"
            : rows().some(
                  (row) => row.state === "needs" || row.state === "failed",
                )
              ? remaining() === 1
                ? "modelDownloads.summaryNeedsOne"
                : "modelDownloads.summaryNeeds"
              : remaining() === 1
                ? "modelDownloads.summaryOne"
                : "modelDownloads.summary",
          {
            name:
              props.request.workflowTitle ?? message("modelDownloads.workflow"),
            count: remaining(),
          },
        )}
        rows={rows()}
        footer={footer()}
        footerWarning={!active() && totals().insufficient}
        closeLabel={message("modelDownloads.close")}
        onClose={props.onClose}
        {...(focusedRow() === undefined ? {} : { focusedRow: focusedRow()! })}
        {...(selectable().length > 1
          ? {
              selection: {
                label: message(
                  allSelected()
                    ? "modelDownloads.selectNone"
                    : "modelDownloads.selectAll",
                ),
                icon: ListChecks,
                onClick: () => {
                  const next = new Set(unchecked());
                  const clear = allSelected();
                  for (const row of selectable()) {
                    if (clear) next.add(row.id);
                    else next.delete(row.id);
                  }
                  setUnchecked(next);
                },
              },
            }
          : {})}
        {...(selectable().length
          ? {
              primary: {
                icon: Download,
                label: message(
                  totals().count === 1
                    ? "modelDownloads.downloadOne"
                    : "modelDownloads.download",
                  { count: totals().count },
                ),
                disabled: totals().count === 0 || totals().insufficient,
                onClick: () => {
                  void props.request.downloadModels?.(
                    models().flatMap((row, index) =>
                      selected().includes(row) ? [index] : [],
                    ),
                  );
                },
              },
            }
          : ready() && props.request.retry
            ? {
                primary: {
                  icon: Play,
                  label: message("modelDownloads.run"),
                  onClick: () => {
                    void props.request.retry?.([]);
                  },
                },
              }
            : {})}
      />
    </ProductDialog>
  );
}
