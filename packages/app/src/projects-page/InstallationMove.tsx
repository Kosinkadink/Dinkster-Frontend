import {
  createEffect,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
} from "solid-js";
import FolderInput from "lucide-solid/icons/folder-input";
import { formatByteSize } from "@dinkster/core";
import { fetchRequest, requestFailure } from "@dinkster/client";
import {
  ProductButton,
  ProductDialog,
  ProductErrorBanner,
  ProductField,
  ProductInlineProblem,
  ProductPanel,
  ProductPath,
  ProductPathInput,
  ProductProjectSection,
} from "@dinkster/ui";
import { createFolderChooser } from "../ChooseFolder.js";
import { useAppMessage } from "../locale.js";
import type { createInstallationJobs } from "./InstallationRestore.js";

export function InstallationMove(props: {
  readonly root: string;
  readonly name: string;
  readonly jobs: ReturnType<typeof createInstallationJobs>;
  readonly onDismiss: () => void;
}) {
  const message = useAppMessage();
  const form = createUniqueId();
  const [destination, setDestination] = createSignal("");
  const [invalid, setInvalid] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const [size, setSize] = createSignal<number | null>(null);
  const [sizeStatus, setSizeStatus] = createSignal<
    "pending" | "ready" | "error"
  >("pending");
  const [sizePending, setSizePending] = createSignal(false);
  const [free, setFree] = createSignal<number | null>(null);
  const [freeStatus, setFreeStatus] = createSignal<
    "idle" | "pending" | "ready" | "error"
  >("idle");
  const [freePending, setFreePending] = createSignal(false);
  const [freeRetry, setFreeRetry] = createSignal(0);
  const [choosing, setChoosing] = createSignal(false);
  const folderChooser = createFolderChooser();
  let input!: HTMLInputElement;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const busy = () => props.jobs.changing() || choosing();
  const edit = (value: string) => {
    setDestination(value);
    setInvalid(undefined);
  };
  const readSize = async () => {
    if (sizePending()) return;
    setSizePending(true);
    try {
      const response = await fetchRequest(
        `/supervisor/installations/space?${new URLSearchParams({ root: props.root })}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw await requestFailure(response);
      const result = await response.json();
      if (!disposed) {
        setSize(
          typeof result.space?.allocatedBytes === "number"
            ? result.space.allocatedBytes
            : null,
        );
        setSizeStatus("ready");
      }
    } catch {
      if (!disposed) setSizeStatus("error");
    } finally {
      if (!disposed) setSizePending(false);
    }
  };
  void readSize();
  let lastDestination = "";
  createEffect(() => {
    const value = destination().trim();
    freeRetry();
    const changed = value !== lastDestination;
    lastDestination = value;
    setFree(null);
    if (!value) {
      setFreeStatus("idle");
      return;
    }
    if (changed) setFreeStatus("pending");
    setFreePending(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetchRequest(
          `/supervisor/installations/space?${new URLSearchParams({ destination: value })}`,
          {
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!response.ok) throw await requestFailure(response);
        const result = await response.json();
        if (!controller.signal.aborted) {
          setFree(
            typeof result.freeBytes === "number" ? result.freeBytes : null,
          );
          setFreeStatus("ready");
        }
      } catch {
        if (!controller.signal.aborted) setFreeStatus("error");
      } finally {
        if (!controller.signal.aborted) setFreePending(false);
      }
    }, 250);
    onCleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  });
  const picked = (parent: string) => {
    const separator = parent.includes("\\") ? "\\" : "/";
    edit(`${parent.replace(/[\\/]+$/u, "")}${separator}${props.name}`);
  };
  const choose = async () => {
    if (busy() || !folderChooser.available()) return;
    setChoosing(true);
    setError(undefined);
    try {
      const parent = await folderChooser.choose(destination());
      if (!disposed && parent) picked(parent);
    } catch {
      if (!disposed) setError(message("projects.new.folderFailed"));
    } finally {
      if (!disposed) {
        setChoosing(false);
        input.focus();
      }
    }
  };
  const apply = async () => {
    if (busy()) return;
    if (props.jobs.blocked()) {
      setError(message("installations.jobs.failed"));
      return;
    }
    setInvalid(undefined);
    setError(undefined);
    if (!destination().trim()) {
      setInvalid(message("installations.move.empty-destination"));
      input.focus();
      return;
    }
    const started = await props.jobs.start({
      operation: "move",
      root: props.root,
      destination: destination().trim(),
    });
    if (disposed) return;
    if (started) {
      props.onDismiss();
      return;
    }
    const refusal = props.jobs.refusal();
    if (!refusal) return;
    const known = [
      "empty-destination",
      "destination-exists",
      "parent-missing",
      "insufficient-space",
      "inside-installation",
    ];
    if (
      known.includes(refusal.code) &&
      (refusal.code !== "insufficient-space" ||
        typeof refusal.neededBytes === "number")
    ) {
      setInvalid(
        message(`installations.move.${refusal.code}`, {
          size: formatByteSize(refusal.neededBytes ?? 0),
        }),
      );
      input.focus();
    } else setError(message("installations.move.failed"));
  };
  const sizeAside = () =>
    sizeStatus() === "pending" ? (
      <span class="dinkster-description">
        {message("installations.sizeLoading")}
      </span>
    ) : sizeStatus() === "error" ? (
      <ProductInlineProblem
        message={message("installations.sizeFailed")}
        retryPending={sizePending()}
        onRetry={readSize}
      />
    ) : size() === null ? undefined : (
      formatByteSize(size()!)
    );
  const freeAside = () =>
    freeStatus() === "pending" ? (
      <span class="dinkster-description">
        {message("installations.sizeLoading")}
      </span>
    ) : freeStatus() === "error" ? (
      <ProductInlineProblem
        message={message("installations.move.freeFailed")}
        retryPending={freePending()}
        onRetry={() => setFreeRetry((n) => n + 1)}
      />
    ) : free() === null ? undefined : (
      message("installations.move.free", { size: formatByteSize(free()!) })
    );
  return (
    <>
      <ProductDialog
        title={message("installations.move.title", { name: props.name })}
        pending={busy()}
        onDismiss={props.onDismiss}
        action={
          <ProductButton
            icon={FolderInput}
            type="submit"
            form={form}
            fill="solid"
          >
            {message("installations.move.apply")}
          </ProductButton>
        }
      >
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
          id={form}
          class="dinkster-stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void apply();
          }}
        >
          <ProductPanel fill="quiet">
            <ProductProjectSection
              title={message("installations.move.from")}
              aside={sizeAside()}
            >
              <ProductPath value={props.root} />
            </ProductProjectSection>
          </ProductPanel>
          <ProductPanel fill="quiet">
            <ProductProjectSection
              title={message("installations.move.to")}
              aside={freeAside()}
            >
              <ProductField label="" error={invalid() ?? ""}>
                {(attributes) => (
                  <ProductPathInput
                    {...attributes}
                    aria-label={message("installations.move.to")}
                    ref={input}
                    value={destination()}
                    autofocus
                    required
                    readOnly={busy()}
                    onInput={(event) => edit(event.currentTarget.value)}
                  />
                )}
              </ProductField>
              <folderChooser.Action
                label={message("installations.move.chooseFolder")}
                disabled={busy()}
                onClick={() => {
                  void choose();
                }}
              />
            </ProductProjectSection>
          </ProductPanel>
        </form>
      </ProductDialog>
      <folderChooser.Dialog />
    </>
  );
}
