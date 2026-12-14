import {
  createEffect,
  createMemo,
  createSignal,
  Index,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import Folder from "lucide-solid/icons/folder";
import Hammer from "lucide-solid/icons/hammer";
import {
  ProductButton,
  ProductErrorBanner,
  ProductField,
  ProductFieldError,
  ProductIconButton,
  ProductInlineProblem,
  ProductPanel,
  ProductPathInput,
  ProductProjectHeader,
  ProductProjectSection,
  ProductSelect,
  ProductSwitch,
  createPageLoad,
  retainedPageRead,
} from "@dinkster/ui";
import { fetchRequest, requestFailure } from "@dinkster/client";
import { createFolderChooser } from "../ChooseFolder.js";
import { useAppMessage } from "../locale.js";
import type {
  createInstallationJobs,
  DevelopmentSource,
  InstallationRefusal,
} from "./InstallationRestore.js";

interface SourceChoice {
  readonly location: string;
  readonly version: string;
  readonly live: boolean;
}
const emptySource = (): SourceChoice => ({
  location: "",
  version: "",
  live: false,
});
const sourceKind = (location: string) =>
  /^(?:[a-z][a-z0-9+.-]*:\/\/|[^\s/\\]+@[^\s/\\]+:)/iu.test(location.trim())
    ? "git"
    : "folder";
const sourceInput = (value: SourceChoice): DevelopmentSource =>
  sourceKind(value.location) === "git"
    ? {
        kind: "git",
        location: value.location.trim(),
        ...(value.version.trim() ? { version: value.version.trim() } : {}),
      }
    : { kind: "folder", location: value.location.trim(), live: value.live };

function SourceFields(props: {
  readonly prefix: string;
  readonly value: SourceChoice;
  readonly kind?: "folder" | "git" | "dev";
  readonly busy: boolean;
  readonly autofocus?: boolean;
  readonly liveLabel?: string;
  readonly onRemove?: () => void;
  readonly errors: Readonly<Record<string, string>>;
  readonly onChange: (value: SourceChoice) => void;
  readonly folderChooser: ReturnType<typeof createFolderChooser>;
  readonly onChoose: (current: string) => Promise<string | undefined>;
}) {
  const message = useAppMessage();
  const kind = createMemo(() => props.kind ?? sourceKind(props.value.location));
  const address = createMemo(() => props.value.location.trim());
  const refs = createPageLoad<
    | {
        readonly refs: readonly string[];
        readonly defaultBranch: string | null;
      }
    | undefined
  >();
  const [refsRetry, setRefsRetry] = createSignal(0);
  let input!: HTMLInputElement;
  onMount(() => {
    if (props.autofocus) input.focus();
  });
  createEffect(() => {
    const location = address();
    const sourceKind = kind();
    const attempt = refsRetry();
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    untrack(() => {
      void refs
        .load(
          retainedPageRead(
            fetch,
            JSON.stringify(["git-refs", sourceKind, location, attempt]),
            async () => {
              if (sourceKind !== "git" || !location) return undefined;
              await new Promise<void>((resolve) => setTimeout(resolve, 250));
              controller.signal.throwIfAborted();
              const response = await fetchRequest(
                `/supervisor/installations/git-refs?${new URLSearchParams({ address: location })}`,
                { cache: "no-store", signal: controller.signal },
              );
              if (!response.ok)
                throw await requestFailure(response, true, { logDetail: true });
              const result = (await response.json()) as {
                branches: string[];
                tags: string[];
                defaultBranch: string | null;
                refusal: unknown;
              };
              controller.signal.throwIfAborted();
              if (result.refusal)
                throw new Error(
                  message("installations.development.refsFailed"),
                );
              return {
                refs: [...new Set([...result.branches, ...result.tags])],
                defaultBranch: result.defaultBranch,
              };
            },
          ),
          { loading: false },
        )
        .then(() => {
          const branch = refs.value()?.defaultBranch;
          if (!controller.signal.aborted && !props.value.version && branch)
            props.onChange({ ...props.value, version: branch });
        });
    });
  });
  const versionStatus = () => {
    if (refs.error()) {
      return (
        <ProductInlineProblem
          message={message("installations.development.refsFailed")}
          retryPending={refs.pending()}
          onRetry={() => setRefsRetry((n) => n + 1)}
        />
      );
    }
    if (refs.pending() && address())
      return message("installations.development.refsLoading");
    return "\u00a0";
  };
  const changeLocation = (location: string) =>
    props.onChange({
      ...props.value,
      location,
      version: "",
      live:
        sourceKind(location) === sourceKind(props.value.location) &&
        props.value.live,
    });
  const label = () =>
    props.prefix.startsWith("packs.")
      ? ""
      : message(
          props.prefix === "editor"
            ? kind() === "dev"
              ? "installations.development.address"
              : `installations.development.editor.${kind()}`
            : "installations.development.source",
        );
  return (
    <div class="dinkster-stack">
      <ProductField
        label={label()}
        {...(props.prefix.startsWith("packs.")
          ? {}
          : { layout: "responsive" as const })}
        error={
          props.errors[`${props.prefix}.location`] ??
          (props.prefix === "editor" ? "" : props.errors[props.prefix]) ??
          ""
        }
        controls={
          kind() === "folder" ? (
            <div class="dinkster-stack">
              <div class="dinkster-actions">
                <props.folderChooser.Action
                  label={message("installations.move.chooseFolder")}
                  disabled={props.busy}
                  onClick={async () => {
                    try {
                      const chosen = await props.onChoose(props.value.location);
                      if (chosen && input.isConnected) changeLocation(chosen);
                    } finally {
                      if (input.isConnected) input.focus();
                    }
                  }}
                />
                <Show when={props.liveLabel && props.value.location.trim()}>
                  <div class="dinkster-actions">
                    <ProductSwitch
                      label={props.liveLabel!}
                      checked={props.value.live}
                      disabled={props.busy}
                      onChange={(live) =>
                        props.onChange({ ...props.value, live })
                      }
                    />
                    <span>{props.liveLabel}</span>
                  </div>
                </Show>
              </div>
              <Show when={props.errors[`${props.prefix}.live`]}>
                {(error) => <ProductFieldError>{error()}</ProductFieldError>}
              </Show>
            </div>
          ) : undefined
        }
      >
        {(attributes) => (
          <div class="dinkster-row-main">
            <div class="dinkster-row-copy">
              <ProductPathInput
                {...attributes}
                aria-label={
                  label() || message("installations.development.source")
                }
                ref={input}
                value={props.value.location}
                readOnly={props.busy}
                placeholder={
                  props.kind
                    ? undefined
                    : message("installations.development.placeholder")
                }
                onInput={(event) => changeLocation(event.currentTarget.value)}
              />
            </div>
            <Show when={props.onRemove}>
              <ProductIconButton
                label={message("installations.development.removePack")}
                icon={X}
                disabled={props.busy}
                onClick={() => props.onRemove?.()}
              />
            </Show>
          </div>
        )}
      </ProductField>
      <Show when={kind() === "git"}>
        <ProductField
          label={message("installations.version")}
          layout="responsive"
          description={versionStatus()}
          error={props.errors[`${props.prefix}.version`] ?? ""}
        >
          {(attributes) => (
            <ProductSelect
              {...attributes}
              editable
              value={props.value.version}
              disabled={props.busy}
              options={(refs.value()?.refs ?? []).map((value) => ({
                value,
                label: value,
              }))}
              onChange={(version) =>
                props.onChange({ ...props.value, version })
              }
            />
          )}
        </ProductField>
      </Show>
    </div>
  );
}

export function InstallationDevelopment(props: {
  readonly root: string;
  readonly name: string;
  readonly jobs: ReturnType<typeof createInstallationJobs>;
  readonly onDismiss: () => void;
}) {
  const message = useAppMessage();
  const [engine, setEngine] = createSignal<SourceChoice>(emptySource());
  const [packs, setPacks] = createSignal<readonly SourceChoice[]>([]);
  const [editorKind, setEditorKind] = createSignal<
    "released" | "folder" | "git" | "dev"
  >("released");
  const [editor, setEditor] = createSignal<SourceChoice>(emptySource());
  const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>(
    {},
  );
  const [error, setError] = createSignal<string>();
  const [picking, setPicking] = createSignal(false);
  const folderChooser = createFolderChooser();
  let form!: HTMLFormElement;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const busy = () => props.jobs.changing() || picking();
  const edited = () => {
    setErrors({});
    setError(undefined);
  };
  const choose = async (current: string) => {
    if (busy() || !folderChooser.available()) return undefined;
    setPicking(true);
    try {
      const chosen = await folderChooser.choose(current);
      return disposed ? undefined : chosen;
    } catch {
      if (!disposed) setError(message("projects.new.folderFailed"));
      return undefined;
    } finally {
      if (!disposed) setPicking(false);
    }
  };
  const fieldProblem = (refusal: InstallationRefusal) =>
    message(
      `installations.development.${
        ["empty-source", "invalid-source", "remote-dev-server"].includes(
          refusal.code,
        )
          ? refusal.code
          : "invalid-source"
      }`,
    );
  const apply = async () => {
    if (busy()) return;
    if (props.jobs.blocked()) {
      setError(message("installations.jobs.failed"));
      return;
    }
    setErrors({});
    setError(undefined);
    if (!engine().location.trim()) {
      setErrors({
        "engine.location": message("installations.development.empty-source"),
      });
      form.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    const editorValue = editor();
    const started = await props.jobs.start({
      operation: "development",
      root: props.root,
      engine: sourceInput(engine()),
      packs: packs().map(sourceInput),
      editor:
        editorKind() === "released"
          ? { kind: "released" }
          : {
              kind: editorKind(),
              location: editorValue.location.trim(),
              ...(editorKind() === "git" && editorValue.version.trim()
                ? { version: editorValue.version.trim() }
                : {}),
            },
    });
    if (disposed) return;
    if (started) {
      props.onDismiss();
      return;
    }
    const problems = Object.fromEntries(
      Object.entries(props.jobs.refusals()).map(([field, refusal]) => [
        field,
        fieldProblem(refusal),
      ]),
    );
    setErrors(problems);
    const visibleFields = new Set(["engine", "engine.location", "editor"]);
    const includeFields = (
      prefix: string,
      value: SourceChoice,
      kind: string = sourceKind(value.location),
      live = false,
    ) => {
      visibleFields.add(prefix);
      visibleFields.add(`${prefix}.location`);
      if (kind === "git") visibleFields.add(`${prefix}.version`);
      if (kind === "folder" && live && value.location.trim())
        visibleFields.add(`${prefix}.live`);
    };
    includeFields("engine", engine(), sourceKind(engine().location), true);
    packs().forEach((value, index) =>
      includeFields(`packs.${index}`, value, sourceKind(value.location), true),
    );
    if (editorKind() !== "released")
      includeFields("editor", editor(), editorKind());
    if (
      props.jobs.refusal() ||
      Object.keys(problems).some((key) => !visibleFields.has(key))
    ) {
      setError(message("installations.development.failed"));
    }
    queueMicrotask(() =>
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
    );
  };
  return (
    <div class="dinkster-stack">
      <ProductProjectHeader
        title={message("installations.development.title")}
        subtitle={message("installations.development.explanation", {
          name: props.name,
        })}
      />
      <Show when={error() ?? props.jobs.error()}>
        {(problem) => (
          <ProductErrorBanner
            onDismiss={() => {
              setError(undefined);
              props.jobs.dismissError();
            }}
          >
            {problem()}
          </ProductErrorBanner>
        )}
      </Show>
      <form
        ref={form}
        class="dinkster-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void apply();
        }}
      >
        <ProductPanel fill="quiet">
          <ProductProjectSection
            title={message("installations.development.engine")}
          >
            <SourceFields
              prefix="engine"
              value={engine()}
              busy={busy()}
              autofocus
              errors={errors()}
              liveLabel={message("installations.development.runFolder")}
              folderChooser={folderChooser}
              onChange={(value) => {
                edited();
                setEngine(value);
              }}
              onChoose={choose}
            />
          </ProductProjectSection>
        </ProductPanel>
        <ProductPanel fill="quiet">
          <ProductProjectSection
            title={message("installations.development.packs")}
            aside={
              <ProductButton
                density="panel"
                icon={Plus}
                disabled={busy()}
                onClick={() => {
                  edited();
                  setPacks((values) => [...values, emptySource()]);
                }}
              >
                {message("installations.development.addPack")}
              </ProductButton>
            }
          >
            <div class="dinkster-stack" data-divided>
              <Index each={packs()}>
                {(row, index) => (
                  <SourceFields
                    prefix={`packs.${index}`}
                    value={row()}
                    busy={busy()}
                    autofocus
                    errors={errors()}
                    liveLabel={message("installations.development.watch")}
                    folderChooser={folderChooser}
                    onChange={(value) => {
                      edited();
                      setPacks((values) =>
                        values.map((item, position) =>
                          position === index ? value : item,
                        ),
                      );
                    }}
                    onChoose={choose}
                    onRemove={() => {
                      edited();
                      setPacks((values) =>
                        values.filter((_, position) => position !== index),
                      );
                    }}
                  />
                )}
              </Index>
            </div>
          </ProductProjectSection>
        </ProductPanel>
        <ProductPanel fill="quiet">
          <ProductProjectSection
            title={message("installations.development.editor")}
          >
            <ProductField
              label={message("installations.development.source")}
              layout="responsive"
              error={errors().editor ?? ""}
            >
              {(attributes) => (
                <ProductSelect
                  {...attributes}
                  value={editorKind()}
                  disabled={busy()}
                  options={(["released", "folder", "git", "dev"] as const).map(
                    (value) => ({
                      value,
                      label: message(
                        `installations.development.editor.${value}`,
                      ),
                    }),
                  )}
                  onChange={(value) => {
                    edited();
                    setEditor(emptySource());
                    setEditorKind(
                      value as "released" | "folder" | "git" | "dev",
                    );
                  }}
                />
              )}
            </ProductField>
            <Show when={editorKind() !== "released"}>
              <SourceFields
                prefix="editor"
                kind={editorKind() as "folder" | "git" | "dev"}
                value={editor()}
                busy={busy()}
                errors={errors()}
                folderChooser={folderChooser}
                onChange={(value) => {
                  edited();
                  setEditor(value);
                }}
                onChoose={choose}
              />
            </Show>
          </ProductProjectSection>
        </ProductPanel>
        <div class="dinkster-actions setup-actions">
          <ProductButton icon={X} disabled={busy()} onClick={props.onDismiss}>
            {message("setup.cancel")}
          </ProductButton>
          <ProductButton icon={Hammer} type="submit" fill="solid">
            {message("installations.development.build")}
          </ProductButton>
        </div>
      </form>
      <folderChooser.Dialog />
    </div>
  );
}
