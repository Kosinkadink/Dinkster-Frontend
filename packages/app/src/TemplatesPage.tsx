import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
} from "solid-js";
import Workflow from "lucide-solid/icons/workflow";
import Download from "lucide-solid/icons/download";
import LayoutTemplate from "lucide-solid/icons/layout-template";
import FolderOpen from "lucide-solid/icons/folder-open";
import type { CollectionEntry, WorkflowDocument } from "@dinkster/core";
import {
  classifyLibraryChange,
  type ModelDownloadRequirement,
} from "@dinkster/client";
import {
  ProductButton,
  ProductErrorBanner,
  ProductInlineProblem,
  ProductTemplateDetail,
  ProductTemplateDownload,
  ProductTemplatesPage,
  createPageLoad,
  retainedPageRead,
  type PageLoadError,
  type ProductTemplateEntry,
} from "@dinkster/ui";
import type { AppState, Backend } from "./app-state.js";
import {
  formatByteSize,
  normalizeTemplateSearch,
  sortTemplateFamilies,
  templateFamily,
  templatesSource,
  type TemplateCollectionRef,
} from "./collections.js";
import { lookupAnswersOf } from "./lookup-demand.js";
import { useAppMessage } from "./locale.js";
import type { ModelDownloadState } from "./model-downloads.js";
import { activeProjectId } from "./projects.js";
import { WorkflowPicture } from "./projects-page/workflow-picture.js";
import { useSignal } from "./solid-adapter.js";
import { RemoteTemplateCatalog } from "./template-catalog.js";
import { sharedWorkflowSummaryWorker } from "./workflow-summary-worker.js";
import { pageLoadFailure } from "./request-failure.js";
import { watchStoreTargetKey } from "./data-invalidation.js";
import { engineModelSettingsRead } from "./engine-reads.js";
import { ProductEmptyState } from "./ProductSurfaces.js";
import Square from "lucide-solid/icons/square";

const makes = ["image", "video", "audio", "3d", "tool"] as const;

/** The real template collection, with page navigation supplied by its tab host. */
export function TemplatesPage(props: {
  readonly app: AppState;
  readonly backend?: Extract<Backend, { protocol: "dinkster" }>;
  readonly onOpen: (entry: CollectionEntry) => Promise<boolean>;
  readonly onBlank: () => void;
  readonly onOpenStorage: () => void;
}) {
  const message = useAppMessage();
  const backendTick = useSignal(props.app.backendsTick);
  const activeTabId = useSignal(props.app.activeTabId);
  const settingsTick = useSignal(props.app.settings.changed);
  const downloadTasks = useSignal(props.app.modelDownloadTasks);
  const backend = () => props.backend ?? props.app.libraryBackend();
  const [error, setError] = createSignal("");
  const [refresh, setRefresh] = createSignal(0);
  const [group, setGroup] = createSignal("all");
  const [search, setSearch] = createSignal("");
  const [selected, setSelected] = createSignal<string>();
  const [view, setView] = createSignal<"result" | "workflow">("result");
  const [opening, setOpening] = createSignal(false);
  const [pictures, setPictures] = createSignal<ReadonlyMap<string, string>>(
    new Map(),
  );
  const [documents, setDocuments] = createSignal<
    ReadonlyMap<string, WorkflowDocument>
  >(new Map());
  const bodies = new Map<
    CollectionEntry,
    Promise<WorkflowDocument | undefined>
  >();
  const [requirements, setRequirements] = createSignal<
    ReadonlyMap<string, readonly ModelDownloadRequirement[]>
  >(new Map());
  const [states, setStates] = createSignal<
    ReadonlyMap<string, readonly ModelDownloadState[]>
  >(new Map());
  const [stopping, setStopping] = createSignal(false);
  const ref = (entry: CollectionEntry) => entry.ref as TemplateCollectionRef;
  const owner = createMemo(() => {
    backendTick();
    activeTabId();
    const current = backend();
    return current !== undefined &&
      props.app.backends.get().includes(current) &&
      current.templatesEnabled.get()
      ? current
      : undefined;
  });
  const available = () => owner() !== undefined;
  const load = createMemo(() => {
    const current = owner();
    const principal = current
      ? useSignal(current.connection.principalGeneration)()
      : undefined;
    const page = createPageLoad<{ entries: readonly CollectionEntry[] }>();
    const read = async () => {
      if (!current) return { entries: [] };
      try {
        const catalog = await templatesSource(props.app, () => current).page({
          query: "",
          limit: Number.MAX_SAFE_INTEGER,
        });
        return { entries: catalog.items };
      } catch (reason) {
        throw pageLoadFailure(reason, message("templatesPage.loadFailed"));
      }
    };
    return {
      page,
      read: current
        ? retainedPageRead(
            current.connection,
            JSON.stringify(["templates", principal]),
            read,
          )
        : read,
    };
  });
  const folders = createMemo(() => {
    const current = owner();
    const principal = current
      ? useSignal(current.connection.principalGeneration)()
      : undefined;
    const page = createPageLoad<boolean>();
    const read = async () => {
      if (!current) return false;
      try {
        return (
          (await engineModelSettingsRead(current.connection)()).locations
            .length === 0
        );
      } catch (reason) {
        throw pageLoadFailure(reason, message("templatesPage.foldersFailed"));
      }
    };
    return {
      page,
      read: current
        ? retainedPageRead(
            current.connection,
            JSON.stringify(["template-folders", principal]),
            read,
          )
        : read,
    };
  });
  const entries = () => load().page.value()?.entries ?? [];
  const noFolders = () => folders().page.value();
  createEffect(() => {
    load().page.value();
    setRequirements(new Map());
  });

  const project = activeProjectId();
  const activeDownloads = (entry: CollectionEntry) =>
    activeProjectId() !== project
      ? []
      : (states().get(entry.id) ?? []).filter(
          (row) =>
            row.queued ||
            (row.job &&
              !["completed", "cancelled", "failed"].includes(row.job.status)),
        );
  const progress = (entry: CollectionEntry): number | undefined => {
    const active = activeDownloads(entry);
    if (active.length === 0) return undefined;
    const total = active.reduce(
      (sum, row) =>
        sum +
        (row.job?.size ??
          (row.plan?.status === "consent-required" ? row.plan.size : 0)),
      0,
    );
    return total === 0
      ? 0
      : active.reduce((sum, row) => sum + (row.job?.received ?? 0), 0) / total;
  };
  const cancellable = (row: ModelDownloadState) =>
    !row.pending &&
    (row.queued ||
      (row.job !== undefined &&
        ["starting", "checking-existing", "downloading"].includes(
          row.job.status,
        )));
  createEffect(() => {
    const owner = backend();
    const wanted = requirements();
    setStates(new Map());
    if (!available() || !owner) return;
    const observations = [...wanted].map(([id, models]) => ({
      id,
      rows: models.map((model) =>
        useSignal(props.app.modelDownloadStateFor(owner, model, project)),
      ),
    }));
    let previous = new Map<string, readonly ModelDownloadState[]>();
    createEffect(() => {
      const next = new Map(
        observations.map(({ id, rows }) => [
          id,
          rows.flatMap((read) => {
            const row = read();
            return row ? [row] : [];
          }),
        ]),
      );
      if (
        [...next].some(([id, rows]) =>
          rows.some(
            (row) =>
              row.job?.status === "completed" &&
              previous
                .get(id)
                ?.some(
                  (old) =>
                    old.job?.jobId === row.job?.jobId &&
                    old.job?.status !== "completed",
                ),
          ),
        )
      ) {
        setRefresh((value) => value + 1);
      }
      previous = next;
      setStates(next);
    });
  });
  const stop = async (entry: CollectionEntry): Promise<void> => {
    const owner = backend();
    if (!available() || !owner || stopping() || activeProjectId() !== project)
      return;
    const targets = activeDownloads(entry).filter(cancellable);
    setStopping(true);
    try {
      const transfers = props.app.modelDownloadsFor(owner, project);
      const results = await Promise.allSettled(
        targets.map((row) =>
          row.queued
            ? transfers.cancel(row.requirement)
            : owner.connection.cancelModelDownload(row.job!.jobId),
        ),
      );
      await transfers.refresh();
      if (
        live &&
        backend() === owner &&
        (results.some((result) => result.status === "rejected") ||
          targets.some(
            (row) =>
              props.app
                .modelDownloadStateFor(owner, row.requirement, project)
                .get()?.error !== undefined,
          ))
      ) {
        setError(message("templatesPage.stopError"));
      }
    } finally {
      if (live) setStopping(false);
    }
  };

  createEffect(() => {
    settingsTick();
    refresh();
    setError("");
    const current = owner();
    if (current) {
      const modelSettings = engineModelSettingsRead(current.connection);
      onCleanup(
        watchStoreTargetKey(current.connection, modelSettings.retained, () =>
          setRefresh((value) => value + 1),
        ),
      );
    }
    if (current)
      onCleanup(
        current.connection.onLibraryChanged((kinds) => {
          if (classifyLibraryChange(kinds) !== "authority")
            setRefresh((value) => value + 1);
        }),
      );
    void load().page.load(load().read);
    void folders().page.load(folders().read);
  });

  createEffect(() => {
    const all = entries();
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    setPictures(new Map());
    for (const entry of all) {
      if (entry.thumbUrl !== undefined || entry.thumbRender === undefined)
        continue;
      void entry
        .thumbRender(abort.signal)
        .then((url) => {
          if (!abort.signal.aborted)
            setPictures((current) => new Map([...current, [entry.id, url]]));
        })
        .catch(() => {
          /* A missing result picture falls back to the workflow. */
        });
    }
  });

  const models = (entry: CollectionEntry) =>
    ref(entry).models.map((model) => ({
      ...model,
      here: !noFolders() && model.here,
    }));
  const missing = (entry: CollectionEntry) =>
    models(entry).filter((model) => !model.here);
  const amount = (entry: CollectionEntry): string | undefined => {
    const left = missing(entry);
    return left.length > 0 && left.every((model) => model.size !== undefined)
      ? formatByteSize(left.reduce((total, model) => total + model.size!, 0))
      : undefined;
  };
  const family = (entry: CollectionEntry) =>
    templateFamily(ref(entry), message);
  const inGroup = (entry: CollectionEntry, id: string): boolean =>
    id === "all" ||
    (id.startsWith("makes:") &&
      (ref(entry).template.tags ?? []).includes(id.slice(6))) ||
    id === `family:${family(entry)}`;
  const groups = createMemo(() => {
    const all = entries();
    const count = (id: string) =>
      all.filter((entry) => inGroup(entry, id)).length;
    const makeRows = makes
      .map((id) => ({
        id: `makes:${id}`,
        label: message(`templatesPage.makes.${id}`),
        count: count(`makes:${id}`),
      }))
      .filter((row) => row.count > 0);
    const families = sortTemplateFamilies(all.map(family), message);
    return [
      {
        label: message("templatesPage.makes"),
        rows: [
          { id: "all", label: message("templatesPage.all"), count: all.length },
          ...makeRows,
        ],
      },
      ...(all.length === 0
        ? []
        : [
            {
              label: message("templatesPage.modelFamily"),
              rows: families.map((label) => ({
                id: `family:${label}`,
                label,
                count: count(`family:${label}`),
              })),
            },
          ]),
    ];
  });
  createEffect(() => {
    if (
      !groups().some((section) =>
        section.rows.some((row) => row.id === group()),
      )
    )
      setGroup("all");
  });
  const shown = createMemo(() => {
    const query = normalizeTemplateSearch(search());
    return entries().filter((entry) => {
      const template = ref(entry).template;
      return (
        inGroup(entry, group()) &&
        (query === "" ||
          [
            template.id,
            entry.title,
            entry.description ?? "",
            family(entry),
            ...(template.tags ?? []),
          ].some((value) => normalizeTemplateSearch(value).includes(query)))
      );
    });
  });
  const current = () =>
    shown().find((entry) => entry.id === selected()) ?? shown()[0];
  const templateDocument = (
    entry: CollectionEntry,
    owner: Extract<Backend, { protocol: "dinkster" }>,
  ): Promise<WorkflowDocument | undefined> => {
    const cached = bodies.get(entry);
    if (cached) return cached;
    const source = ref(entry);
    const body =
      source.kind === "remote"
        ? new RemoteTemplateCatalog(
            props.app.settings.get<string>("templates.registryUrl"),
          ).fetchBody(source.template)
        : owner.connection.fetchTemplateBody(source.pack, source.id);
    bodies.set(entry, body);
    return body;
  };
  let catalogGeneration = 0;
  const ensureTemplateDocument = (id: string): void => {
    const owner = backend();
    if (!owner || !available() || documents().has(id)) return;
    const entry = entries().find((item) => item.id === id);
    if (!entry) return;
    const gen = catalogGeneration;
    void templateDocument(entry, owner)
      .then((document) => {
        if (live && gen === catalogGeneration && document) {
          setDocuments((previous) =>
            previous.get(entry.id) === document
              ? previous
              : new Map([...previous, [entry.id, document]]),
          );
        }
      })
      .catch(() => {
        /* An unavailable workflow keeps its picture area empty. */
      });
  };
  createEffect(() => {
    entries();
    backend();
    available();
    catalogGeneration += 1;
    bodies.clear();
    setDocuments(new Map());
  });
  const modelRequirements = async (
    entry: CollectionEntry,
    owner: Extract<Backend, { protocol: "dinkster" }>,
  ): Promise<readonly ModelDownloadRequirement[]> => {
    const registry = owner.registry.get();
    if (!registry) return [];
    const document = await templateDocument(entry, owner);
    if (!document) throw new Error("Template unavailable");
    return sharedWorkflowSummaryWorker().summarizeModels(
      document,
      registry.resolve,
      lookupAnswersOf(owner.lookups),
      { digest: ref(entry).template.digest },
    );
  };
  const downloadingNames = createMemo(() => {
    const owner = backend();
    return [
      ...new Set(
        (owner ? (downloadTasks().get(owner) ?? []) : []).map(
          (task) => task.name,
        ),
      ),
    ]
      .sort()
      .join("\0");
  });
  createEffect(() => {
    const all = entries();
    const owner = backend();
    const names = downloadingNames().split("\0");
    const selected = current();
    let live = true;
    if (owner && available()) {
      for (const entry of all.filter(
        (item) =>
          item === selected ||
          ref(item).models.some((model) => names.includes(model.name)),
      )) {
        void modelRequirements(entry, owner)
          .then((models) => {
            if (live)
              setRequirements(
                (previous) => new Map([...previous, [entry.id, models]]),
              );
          })
          .catch(() => {
            /* Opening or reviewing reports an unavailable template. */
          });
      }
    }
    onCleanup(() => {
      live = false;
    });
  });
  const tile = (entry: CollectionEntry): ProductTemplateEntry => ({
    id: entry.id,
    name: entry.title,
    family: family(entry),
    picture: entry.thumbUrl ?? pictures().get(entry.id),
    progress: progress(entry),
    missing:
      noFolders() === undefined || missing(entry).length === 0
        ? undefined
        : (amount(entry) ??
          message("templatesPage.missingCount", {
            count: missing(entry).length,
          })),
  });
  const drawing = (entry: ProductTemplateEntry) => {
    createEffect(() => {
      ensureTemplateDocument(entry.id);
    });
    return (
      <Show when={documents().get(entry.id)} keyed>
        {(document) => (
          <WorkflowPicture
            document={document}
            resolve={backend()?.registry.get()?.resolve ?? (() => undefined)}
            widgets={props.app.widgetRegistry}
          />
        )}
      </Show>
    );
  };
  let live = true;
  let review: AbortController | undefined;
  let reviewCurrent = () => true;
  onCleanup(() => {
    live = false;
    review?.abort();
  });
  createEffect(() => {
    backendTick();
    settingsTick();
    if (!available() || !reviewCurrent()) review?.abort();
  });
  const download = async (entry: CollectionEntry): Promise<void> => {
    const owner = backend();
    const registry = owner?.registry.get();
    if (
      opening() ||
      !owner ||
      !registry ||
      entry.owner !== owner.id ||
      !available()
    )
      return;
    review?.abort();
    const controller = new AbortController();
    review = controller;
    const previousConsent = props.app.assetConsent.get();
    const project = activeProjectId();
    const current = () =>
      live &&
      !controller.signal.aborted &&
      backend() === owner &&
      available() &&
      owner.registry.get() === registry &&
      activeProjectId() === project;
    reviewCurrent = current;
    setOpening(true);
    setError("");
    try {
      const requirements = await modelRequirements(entry, owner);
      if (!current()) return;
      if (
        requirements.length === 0 ||
        missing(entry).some(
          (model) => !requirements.some((item) => item.name === model.name),
        )
      ) {
        throw new Error("Template has unresolved model requirements");
      }
      if (!current() || props.app.assetConsent.get() !== previousConsent)
        return;
      setRequirements(
        (previous) => new Map([...previous, [entry.id, requirements]]),
      );
      props.app.openModelDownloads(owner, requirements, {
        workflowTitle: entry.title,
        signal: controller.signal,
        stillCurrent: current,
        missing: requirements.filter((requirement) =>
          missing(entry).some((model) => model.name === requirement.name),
        ),
      });
    } catch {
      if (current())
        setError(message("templatesPage.reviewError", { name: entry.title }));
    } finally {
      if (live) setOpening(false);
    }
  };
  const open = async (id: string): Promise<void> => {
    const entry = entries().find((candidate) => candidate.id === id);
    const owner = backend();
    if (
      opening() ||
      !entry ||
      !owner ||
      entry.owner !== owner.id ||
      !available()
    )
      return;
    setOpening(true);
    setError("");
    try {
      const opened = await props.onOpen(entry);
      if (live && !opened)
        setError(message("templateGallery.openError", { name: entry.title }));
    } catch {
      if (live)
        setError(message("templateGallery.openError", { name: entry.title }));
    } finally {
      if (live) setOpening(false);
    }
  };

  return (
    <Show when={available()}>
      <section
        class="templates-page dinkster-root"
        data-testid="templates-page"
      >
        <Show when={error() !== ""}>
          <ProductErrorBanner onDismiss={() => setError("")}>
            {error()}
          </ProductErrorBanner>
        </Show>
        <ProductTemplatesPage
          load={load()}
          title={message("templatesPage.title")}
          groups={groups()}
          group={group()}
          onGroup={setGroup}
          searchLabel={message("templatesPage.search")}
          clearSearchLabel={message("common.clearSearch")}
          search={search()}
          onSearch={(value) => {
            if (value.trim() !== "" && search().trim() === "") setGroup("all");
            setSearch(value);
          }}
          leave={
            <ProductButton
              icon={Workflow}
              intent="add"
              disabled={opening()}
              onClick={props.onBlank}
            >
              {message("templatesPage.blank")}
            </ProductButton>
          }
          templates={
            load().page.value() === undefined ? undefined : shown().map(tile)
          }
          selected={current()?.id}
          onSelect={(id) => {
            setSelected(id);
            setView("result");
          }}
          onOpen={(id) => {
            void open(id);
          }}
          drawing={drawing}
          loadingLabel={message("templateGallery.loading")}
          empty={
            entries().length === 0 ? (
              <ProductEmptyState title={message("templatesPage.empty")} />
            ) : (
              message("templatesPage.noMatches")
            )
          }
        >
          <Show when={current()}>
            {(entry) => (
              <ProductTemplateDetail
                template={tile(entry())}
                drawing={drawing}
                view={view()}
                onView={setView}
                viewLabels={{
                  result: message("templatesPage.result"),
                  workflow: message("templatesPage.workflow"),
                }}
                summary={[
                  family(entry()),
                  ...makes
                    .filter((make) =>
                      ref(entry()).template.tags?.includes(make),
                    )
                    .map((make) => message(`templatesPage.makes.${make}`)),
                ].join(" - ")}
                description={entry().description}
                needs={
                  models(entry()).length === 0
                    ? undefined
                    : {
                        label: message("templatesPage.needs"),
                        summary:
                          noFolders() === undefined
                            ? ""
                            : message("templatesPage.hereCount", {
                                count:
                                  models(entry()).length -
                                  missing(entry()).length,
                                total: models(entry()).length,
                              }),
                        hereLabel: message("templatesPage.here"),
                        missingLabel: message("templatesPage.missing"),
                        downloadingLabel: message(
                          "templatesPage.downloadingModel",
                        ),
                        pendingLabel: message(
                          folders().page.error()
                            ? "templatesPage.unknown"
                            : "templatesPage.checking",
                        ),
                        models: models(entry()).map((model) => ({
                          name: model.name,
                          here: model.here,
                          pending: noFolders() === undefined,
                          downloading: activeDownloads(entry()).some(
                            (row) => row.requirement.name === model.name,
                          ),
                          size:
                            model.size === undefined
                              ? undefined
                              : formatByteSize(model.size),
                        })),
                      }
                }
                facts={[
                  {
                    label: message("templatesPage.pack"),
                    value:
                      ref(entry()).packDisplayName ??
                      ref(entry()).template.pack,
                  },
                  {
                    label: message("templatesPage.from"),
                    value: message(
                      ref(entry()).kind === "remote"
                        ? "templateGallery.source.remote"
                        : "templateGallery.source.installed",
                    ),
                  },
                ]}
                actions={
                  <>
                    <span class="templates-page-folder-status">
                      <Show when={models(entry()).length > 0}>
                        <span class="templates-page-folder-answer">
                          <Show when={noFolders() !== undefined}>
                            <Show when={missing(entry()).length > 0}>
                              <Show
                                when={progress(entry()) !== undefined}
                                fallback={
                                  <Show
                                    when={noFolders()}
                                    fallback={
                                      <ProductButton
                                        icon={Download}
                                        disabled={
                                          opening() || noFolders() === undefined
                                        }
                                        onClick={() => {
                                          void download(entry());
                                        }}
                                      >
                                        {message(
                                          "templatesPage.downloadCount",
                                          { count: missing(entry()).length },
                                        )}
                                        <Show when={amount(entry())}>
                                          {(size) => (
                                            <span class="dinkster-template-fact-detail">
                                              {size()}
                                            </span>
                                          )}
                                        </Show>
                                      </ProductButton>
                                    }
                                  >
                                    <span class="dinkster-template-folder">
                                      <span class="dinkster-description">
                                        {message("templatesPage.noFolder")}
                                      </span>
                                      <ProductButton
                                        density="panel"
                                        icon={FolderOpen}
                                        onClick={props.onOpenStorage}
                                      >
                                        {message("templatesPage.openStorage")}
                                      </ProductButton>
                                    </span>
                                  </Show>
                                }
                              >
                                <ProductTemplateDownload
                                  label={message("templatesPage.downloading", {
                                    count: activeDownloads(entry()).length,
                                    percent: Math.round(
                                      progress(entry())! * 100,
                                    ),
                                  })}
                                  progress={progress(entry())!}
                                  stop={
                                    <ProductButton
                                      density="panel"
                                      icon={Square}
                                      disabled={
                                        stopping() ||
                                        !activeDownloads(entry()).some(
                                          cancellable,
                                        )
                                      }
                                      onClick={() => {
                                        void stop(entry());
                                      }}
                                    >
                                      {message("templatesPage.stop")}
                                    </ProductButton>
                                  }
                                />
                              </Show>
                            </Show>
                          </Show>
                        </span>
                        <Show when={folders().page.error()}>
                          {(problem) => (
                            <ProductInlineProblem
                              message={problem().message}
                              retryPending={folders().page.pending()}
                              onRetry={
                                (problem() as PageLoadError).retryable
                                  ? () => {
                                      void folders().page.load(folders().read);
                                    }
                                  : undefined
                              }
                            />
                          )}
                        </Show>
                      </Show>
                    </span>
                    <ProductButton
                      icon={LayoutTemplate}
                      fill="solid"
                      pending={opening()}
                      onClick={() => {
                        void open(entry().id);
                      }}
                    >
                      {message("templatesPage.use")}
                    </ProductButton>
                  </>
                }
              />
            )}
          </Show>
        </ProductTemplatesPage>
      </section>
    </Show>
  );
}
