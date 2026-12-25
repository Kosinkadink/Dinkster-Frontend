import { createSignal, createUniqueId, For, Show } from "solid-js";
import Trash2 from "lucide-solid/icons/trash-2";
import { formatByteSize } from "@dinkster/core";
import type {
  LibraryProject,
  ProjectDeletion,
  ProjectRemoval,
} from "@dinkster/client";
import {
  createPageLoad,
  ProductConfirmationDialog,
  ProductNotice,
  ProductPageLoad,
  ProductSwitch,
} from "@dinkster/ui";
import { useAppMessage } from "../locale.js";
import { placeLabel } from "../storage-places.js";

export function DeleteProjectDialog(props: {
  readonly project: LibraryProject;
  readonly unsavedWorkflows: number;
  readonly read: (project: LibraryProject) => Promise<ProjectRemoval>;
  readonly remove: (
    project: LibraryProject,
    folders?: Pick<ProjectRemoval, "folderRevision" | "projectFoldersRevision">,
  ) => Promise<ProjectDeletion>;
  readonly onDeleted: (
    project: LibraryProject,
    result: ProjectDeletion,
  ) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const message = useAppMessage();
  const toggle = createUniqueId();
  const page = createPageLoad<ProjectRemoval>();
  const read = () => props.read(props.project);
  void page.load(read);
  const [files, setFiles] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const selected = () =>
    page.value()?.folders.filter((folder) => folder.canDelete) ?? [];
  const totals = () => ({
    folders: selected().length,
    files: selected().reduce((total, folder) => total + folder.files!, 0),
    bytes: formatByteSize(
      selected().reduce((total, folder) => total + folder.bytes!, 0),
    ),
    name: selected().length ? placeLabel(message, selected()[0]!) : "",
  });
  const summary = () =>
    message(
      selected().length === 1
        ? "projects.delete.folderSummary.one"
        : "projects.delete.folderSummary.many",
      totals(),
    );
  const remove = async () => {
    const preview = page.value();
    if (!preview || page.pending() || page.error() || pending()) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await props.remove(
        preview.project,
        files()
          ? {
              folderRevision: preview.folderRevision,
              projectFoldersRevision: preview.projectFoldersRevision,
            }
          : undefined,
      );
      await props.onDeleted(preview.project, result);
    } catch {
      setError(message("projects.delete.failed"));
    } finally {
      setPending(false);
    }
  };
  const items = () => {
    const preview = page.value();
    if (!preview) return [];
    return [
      { key: "workflows", count: preview.workflows },
      { key: "history", count: preview.history },
    ]
      .filter((row) => row.count > 0)
      .map((row) => ({
        name: message(`projects.delete.${row.key}`),
        outcome: String(row.count),
      }));
  };
  const consequence = () => {
    const preview = page.value();
    return message(
      preview && !preview.workflows && !preview.history
        ? "projects.delete.empty"
        : "projects.delete.consequence",
    );
  };
  return (
    <ProductConfirmationDialog
      title={message("projects.delete.title", {
        project: page.value()?.project.name ?? props.project.name,
      })}
      consequence={consequence()}
      items={items()}
      error={error()}
      actionIcon={Trash2}
      actionLabel={message(
        files() ? "projects.delete.actionFiles" : "projects.delete.action",
      )}
      intent="remove"
      pending={pending()}
      disabled={!page.value() || page.pending() || !!page.error()}
      onConfirm={() => void remove()}
      onCancel={props.onCancel}
    >
      <Show
        when={page.value()}
        fallback={
          <ProductPageLoad
            page={page}
            read={read}
            loadingLabel={message("projects.delete.loading")}
          >
            {undefined}
          </ProductPageLoad>
        }
      >
        {(value) => {
          const preview = value();
          return (
            <div class="dinkster-stack">
              <Show when={preview.runs}>
                <ProductNotice tone="warning">
                  {message(
                    preview.runs === 1
                      ? "projects.delete.running.one"
                      : "projects.delete.running.many",
                    {
                      work: message(
                        preview.runs === 1
                          ? "projects.delete.run.one"
                          : "projects.delete.run.many",
                        { count: preview.runs },
                      ),
                    },
                  )}
                </ProductNotice>
              </Show>
              <Show when={props.unsavedWorkflows}>
                <ProductNotice tone="warning">
                  {message(
                    props.unsavedWorkflows === 1
                      ? "projects.delete.unsavedChanges.one"
                      : "projects.delete.unsavedChanges.many",
                    {
                      work: message(
                        props.unsavedWorkflows === 1
                          ? "projects.delete.workflow.one"
                          : "projects.delete.workflow.many",
                        { count: props.unsavedWorkflows },
                      ),
                    },
                  )}
                </ProductNotice>
              </Show>
              <Show
                when={!files()}
                fallback={
                  <>
                    <ProductNotice tone="warning">
                      {message(
                        totals().files === 0
                          ? selected().length === 1
                            ? "projects.delete.removeEmptyFolder.one"
                            : "projects.delete.removeEmptyFolder.many"
                          : selected().length === 1
                            ? "projects.delete.removeFiles.one"
                            : "projects.delete.removeFiles.many",
                        totals(),
                      )}
                    </ProductNotice>
                    <For
                      each={preview.folders.filter(
                        (folder) => !folder.canDelete,
                      )}
                    >
                      {(folder) => {
                        const others = folder.usedBy.filter(
                          (owner) => owner.id !== preview.project.id,
                        );
                        return (
                          <ProductNotice>
                            {message(
                              others.length
                                ? "projects.delete.keptShared"
                                : !folder.createdByProject
                                  ? "projects.delete.keptAdded"
                                  : !folder.writable
                                    ? "projects.delete.keptReadOnly"
                                    : "projects.delete.keptUnavailable",
                              {
                                folder: placeLabel(message, folder),
                                projects: others
                                  .map((owner) => `"${owner.name}"`)
                                  .join(", "),
                              },
                            )}
                          </ProductNotice>
                        );
                      }}
                    </For>
                  </>
                }
              >
                <ProductNotice>
                  {message(
                    !preview.folders.length
                      ? "projects.delete.noFiles"
                      : preview.folders.every((folder) => folder.files !== null)
                        ? "projects.delete.keptFiles"
                        : "projects.delete.keptUnknownFiles",
                    {
                      folders: preview.folders.length,
                      files: preview.folders.reduce(
                        (total, folder) => total + (folder.files ?? 0),
                        0,
                      ),
                    },
                  )}
                </ProductNotice>
              </Show>
              <Show when={selected().length}>
                <div role="separator" class="dinkster-menu-separator" />
                <div class="dinkster-project-section-header">
                  <div class="dinkster-row-copy">
                    <label for={toggle}>
                      {message("projects.delete.alsoFiles")}
                    </label>
                    <p class="dinkster-description" id={`${toggle}-summary`}>
                      {summary()}
                    </p>
                  </div>
                  <ProductSwitch
                    id={toggle}
                    aria-describedby={`${toggle}-summary`}
                    label={message("projects.delete.alsoFiles")}
                    checked={files()}
                    disabled={pending()}
                    onChange={setFiles}
                  />
                </div>
              </Show>
            </div>
          );
        }}
      </Show>
    </ProductConfirmationDialog>
  );
}
