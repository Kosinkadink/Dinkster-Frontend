import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import Save from "lucide-solid/icons/save";
import LogIn from "lucide-solid/icons/log-in";
import type {
  AccountProjectChoices,
  AccountStatus,
  DinksterConnection,
  LibraryProject,
} from "@dinkster/client";
import {
  createPageLoad,
  retainedPageRead,
  invalidatePageReads,
  ProductPageLoad,
  ProductButton,
  ProductDialog,
  ProductField,
  ProductInlineProblem,
  ProductPanel,
  ProductSelect,
} from "@dinkster/ui";
import { useAppMessage } from "./locale.js";
import { pageLoadFailure } from "./request-failure.js";
import { useSignal } from "./solid-adapter.js";
import { invalidateProjectsStore } from "./data-invalidation.js";

type AccountProjectConnection = Pick<
  DinksterConnection,
  | "getProject"
  | "accountStatus"
  | "accountProjects"
  | "setProjectAccountLink"
  | "principalGeneration"
>;

export function ProjectAccountLink(props: {
  readonly connection: AccountProjectConnection;
  readonly projectId: string;
  readonly onSignIn?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onSaved: (project: LibraryProject) => void;
}) {
  const message = useAppMessage();
  const principal = createMemo(() =>
    useSignal(props.connection.principalGeneration),
  );
  const load = createMemo(() => {
    const connection = props.connection;
    const id = props.projectId;
    const key = JSON.stringify(["project-account-link", principal()(), id]);
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const read = retainedPageRead(connection, key, async () => {
      try {
        const [project, status] = await Promise.all([
          connection.getProject(id, controller.signal),
          connection.accountStatus(controller.signal),
        ]);
        const choices =
          status.available && status.signedIn && status.signIn !== "pending"
            ? await connection.accountProjects(controller.signal)
            : undefined;
        const refreshed =
          choices && project.accountProject
            ? await connection.getProject(id, controller.signal)
            : project;
        controller.signal.throwIfAborted();
        return { project: refreshed, status, choices };
      } catch (cause) {
        throw pageLoadFailure(cause, message("request.projectsLoadFailed"));
      }
    });
    return {
      connection,
      controller,
      read,
      page: createPageLoad<Awaited<ReturnType<typeof read>>>(),
    };
  });
  const [project, setProject] = createSignal<LibraryProject>();
  const [status, setStatus] = createSignal<AccountStatus>();
  const [choices, setChoices] = createSignal<AccountProjectChoices>();
  const [selection, setSelection] = createSignal("");
  const loading = () => load().page.pending();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal(false);

  createEffect(() => {
    const owner = load();
    setProject(undefined);
    setStatus(undefined);
    setChoices(undefined);
    setSelection("");
    setSaving(false);
    setError(false);
    untrack(() => {
      void owner.page.load(owner.read);
    });
  });
  createEffect(() => {
    const answer = load().page.value();
    if (!answer || untrack(saving)) return;
    const first = untrack(project) === undefined;
    setProject(answer.project);
    setStatus(answer.status);
    setChoices(answer.choices);
    if (first) {
      const link = answer.project.accountProject;
      setSelection(link?.id ?? "");
    }
  });

  const save = async (accountProject: string | null): Promise<void> => {
    const record = project();
    const controller = load().controller;
    if (
      !record ||
      loading() ||
      saving() ||
      !controller ||
      controller.signal.aborted
    )
      return;
    const connection = props.connection;
    setSaving(true);
    setError(false);
    invalidateProjectsStore(connection, record.id);
    invalidatePageReads(connection);
    try {
      const current = await connection.getProject(record.id, controller.signal);
      if (controller.signal.aborted) return;
      if (!record.uid || current.uid !== record.uid)
        throw new Error("Project changed");
      if (current.revision !== record.revision) {
        setProject(current);
        throw new Error("Project changed");
      }
      const saved = await connection.setProjectAccountLink(
        record.id,
        accountProject,
        record.revision,
        controller.signal,
      );
      invalidateProjectsStore(connection, record.id);
      invalidatePageReads(connection);
      if (!controller.signal.aborted) props.onSaved(saved);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  };
  const changed = () => {
    const link = project()?.accountProject;
    const listed = choices();
    return selection() === ""
      ? link != null
      : link?.id !== selection() ||
          (listed !== undefined && link?.issuer !== listed.issuer);
  };
  const signedIn = () => status()?.signedIn && status()?.signIn !== "pending";
  const options = () => {
    const projects = choices()?.projects ?? [];
    const link = project()?.accountProject;
    return [
      ...(link && !projects.some((item) => item.id === link.id)
        ? [
            {
              value: link.id,
              label: link.displayName ?? message("projectAccount.current"),
            },
          ]
        : []),
      ...projects.map((item) => ({
        value: item.id,
        label: item.displayName ?? message("projectAccount.current"),
      })),
      { value: "", label: message("projectAccount.unlinked") },
    ];
  };

  // The nested dialog must not trigger the Projects dialog's backdrop or shortcuts.
  return (
    <div
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <ProductDialog
        title={message("projectAccount.title")}
        size="wide"
        pending={saving()}
        onDismiss={props.onClose}
        action={
          <ProductButton
            icon={Save}
            intent="add"
            fill="solid"
            pending={saving()}
            labels={[
              message("projectAccount.save"),
              message("projectAccount.saving"),
            ]}
            disabled={loading() || !changed() || !project()?.uid || error()}
            onClick={() => {
              void save(selection() || null);
            }}
          >
            {message(
              saving() ? "projectAccount.saving" : "projectAccount.save",
            )}
          </ProductButton>
        }
      >
        <ProductPageLoad
          page={load().page}
          read={load().read}
          presentation="inline"
          loadingLabel={message("projectAccount.loading")}
        >
          <Show when={project()}>
            {(record) => (
              <>
                <p class="dinkster-description">{record().name}</p>
                <ProductPanel fill="quiet">
                  <ProductField
                    label={message("projectAccount.choice")}
                    layout={signedIn() ? "inline" : "responsive"}
                  >
                    {(attributes) => (
                      <Show
                        when={signedIn() || record().accountProject}
                        fallback={
                          <div class="dinkster-actions">
                            <span>{message("projectAccount.signIn")}</span>
                            <ProductButton
                              icon={LogIn}
                              disabled={
                                !props.onSignIn || !status()?.canStartSignIn
                              }
                              onClick={() => props.onSignIn?.()}
                            >
                              {message("shell.account.signIn")}
                            </ProductButton>
                          </div>
                        }
                      >
                        <div class="dinkster-actions" data-layout="input">
                          <ProductSelect
                            {...attributes}
                            value={selection()}
                            disabled={saving()}
                            onChange={(value) => {
                              setSelection(value);
                              setError(false);
                            }}
                            options={options()}
                          />
                          <Show when={!signedIn()}>
                            <ProductButton
                              icon={LogIn}
                              disabled={
                                saving() ||
                                !props.onSignIn ||
                                !status()?.canStartSignIn
                              }
                              onClick={() => props.onSignIn?.()}
                            >
                              {message("shell.account.signIn")}
                            </ProductButton>
                          </Show>
                        </div>
                      </Show>
                    )}
                  </ProductField>
                  <Show when={signedIn()}>
                    <Show
                      when={choices()?.projects.length}
                      fallback={
                        <p class="dinkster-description">
                          {message("projectAccount.empty")}
                        </p>
                      }
                    >
                      <div>
                        <p class="dinkster-description">
                          {message("projectAccount.notice")}
                        </p>
                        <p class="dinkster-description">
                          {message("projectAccount.files")}
                        </p>
                      </div>
                    </Show>
                  </Show>
                </ProductPanel>
                <Show when={error()}>
                  <ProductInlineProblem
                    message={message("projectAccount.error")}
                    retryPending={saving()}
                    onRetry={() => save(selection() || null)}
                  />
                </Show>
              </>
            )}
          </Show>
        </ProductPageLoad>
      </ProductDialog>
    </div>
  );
}
