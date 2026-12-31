import {
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  onMount,
  type JSX,
} from "solid-js";
import {
  fetchSupervisorEngineLog,
  type SupervisorStatus,
} from "@dinkster/client";
import {
  ProductButton,
  ProductCodeBlock,
  ProductDialog,
  ProductIcon,
  ProductLoading,
  ProductRetryButton,
  ProductSpinner,
  ProductWaitClock,
  ProductScrollbar,
} from "@dinkster/ui";
import CircleAlert from "lucide-solid/icons/circle-alert";
import Power from "lucide-solid/icons/power";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Server from "lucide-solid/icons/server";
import { useAppMessage } from "./locale.js";
import {
  SandboxRemediation,
  sandboxRemediationCommands,
} from "./SandboxRemediation.js";
import ScrollText from "lucide-solid/icons/scroll-text";
import type { HomeRecovery } from "./home-recovery.js";
import type { Backend } from "./app-state.js";

export function EngineRunControl(props: {
  readonly status: SupervisorStatus;
  readonly recovery?: ReturnType<HomeRecovery["state"]> | undefined;
  readonly updating?: boolean | undefined;
  readonly catalogState?: ReturnType<Backend["schemaState"]["get"]> | undefined;
  readonly onRetryCatalog?: () => Promise<void>;
  readonly baseUrl: string;
  readonly onRestart: () => Promise<void>;
  readonly onOpenInstallation?: (() => void) | undefined;
  readonly children?: JSX.Element;
}) {
  const message = useAppMessage();
  const [reasonOpen, setReasonOpen] = createSignal(false);
  const [restarting, setRestarting] = createSignal(false);
  const [logOpen, setLogOpen] = createSignal(false);
  const sandboxDetail = () =>
    props.status.reason?.detail?.trim().replace(/[.!?]+$/u, "");
  const reasonId = `engine-reason-${createUniqueId()}`;
  let root!: HTMLDivElement;
  let trigger: HTMLButtonElement | undefined;
  let reason: HTMLElement | undefined;

  createEffect(
    on(
      () =>
        [
          props.baseUrl,
          props.status.open?.root,
          props.status.open?.engine,
        ] as const,
      (installation, previous) => {
        // Tab replacements can invalidate the getters without changing the installation.
        if (
          previous &&
          installation.every((value, index) => value === previous[index])
        )
          return;
        setLogOpen(false);
        setReasonOpen(false);
      },
    ),
  );
  createEffect(() => {
    if (props.status.state !== "failed") setReasonOpen(false);
  });
  createEffect(() => {
    if (reasonOpen())
      queueMicrotask(() =>
        reason?.querySelector<HTMLButtonElement>("button")?.focus(),
      );
  });

  const closeReason = (restoreFocus = false): void => {
    setReasonOpen(false);
    if (restoreFocus) trigger?.focus();
  };
  onMount(() => {
    const outside = (event: PointerEvent): void => {
      if (
        reasonOpen() &&
        event.target instanceof Node &&
        !root.contains(event.target)
      )
        closeReason();
    };
    window.addEventListener("pointerdown", outside, true);
    onCleanup(() => window.removeEventListener("pointerdown", outside, true));
  });
  const restart = async (): Promise<void> => {
    if (restarting()) return;
    closeReason();
    setRestarting(true);
    try {
      await props.onRestart();
    } finally {
      setRestarting(false);
    }
  };
  const showLog = (): void => {
    closeReason();
    setLogOpen(true);
  };
  const percent = (): number | undefined => {
    const progress = props.status.progress;
    return progress && progress.total > 0
      ? Math.round(
          Math.min(1, Math.max(0, progress.done / progress.total)) * 100,
        )
      : undefined;
  };

  const startingLabel = (): string => {
    if (props.status.libraryPause === "moving")
      return message("shell.library.movingShort");
    if (
      props.status.libraryPause === "updating" ||
      props.status.detail === "Updating library..."
    )
      return message("shell.library.updatingShort");
    if (props.recovery === "restarting")
      return message("shell.engine.restartingControl");
    if (props.status.state === "ready" && props.catalogState?.status === "loading" && !props.status.progress)
      return message("shell.engine.loadingNodes");
    return message("shell.engine.startingControl");
  };

  return (
    <div
      ref={root}
      class="engine-run-control"
      data-testid="engine-run-control"
      data-state={props.status.state}
      onKeyDown={(event) => {
        if (event.key === "Escape" && reasonOpen()) {
          event.preventDefault();
          closeReason(true);
        }
      }}
    >
      <Switch fallback={props.children}>
        <Match when={props.updating === true}>{props.children}</Match>
        <Match when={props.recovery === "failed"}>
          <span class="engine-run-starting" role="status">
            {message("shell.engine.notRespondingControl")}
          </span>
        </Match>
        <Match when={props.status.state === "ready" && !props.status.libraryPause &&
          !props.status.progress && (!props.recovery || props.recovery === "ready") &&
          props.catalogState?.status === "error" && props.catalogState.failure}>
          {(failure) => <span class="engine-run-starting">
            <span role="alert">{message("shell.status.nodesNotLoaded")}</span>
            <Show when={failure().retryable && props.onRetryCatalog}>
              {(retry) => <ProductRetryButton onClick={() => retry()()} />}
            </Show>
          </span>}
        </Match>
        <Match
          when={
            props.status.state === "starting" ||
            props.status.libraryPause === "moving" ||
            props.recovery === "restarting" ||
            props.recovery === "reconnecting" ||
            (props.status.state === "ready" &&
              ((props.catalogState && props.catalogState.status !== "ready") || props.status.progress !== undefined))
          }
        >
          <span class="engine-run-starting" role="status" aria-live="polite">
            <ProductSpinner label={startingLabel()} />
            <span>{startingLabel()}</span>
            <Show when={percent() !== undefined} fallback={<ProductWaitClock />}>
              <span class="engine-run-percent">{percent()}%</span>
            </Show>
          </span>
        </Match>
        <Match when={props.status.state === "stopped"}>
          <ProductButton
            intent="add"
            icon={Power}
            data-testid="engine-start"
            pending={restarting()}
            onClick={() => void restart()}
          >
            {message("shell.engine.start")}
          </ProductButton>
        </Match>
        <Match when={props.status.state === "failed"}>
          <ProductButton
            ref={trigger}
            intent="remove"
            data-testid="engine-failed"
            aria-expanded={reasonOpen()}
            aria-controls={reasonId}
            aria-haspopup="dialog"
            onClick={() => setReasonOpen((open) => !open)}
          >
            <ProductIcon icon={CircleAlert} />
            {message("shell.engine.failed")}
          </ProductButton>
          <ProductButton
            icon={RotateCw}
            data-testid="engine-restart"
            pending={restarting()}
            onClick={() => void restart()}
          >
            {message("shell.engine.restartShort")}
          </ProductButton>
        </Match>
      </Switch>
      <Show when={reasonOpen()}>
        <section
          ref={reason}
          id={reasonId}
          class="engine-run-reason"
          role="dialog"
          aria-label={message("shell.engine.failed")}
        >
          <Show
            when={props.status.reason?.code === "sandbox-unavailable"}
            fallback={
              <strong>
                {(
                  props.status.detail || message("shell.engine.notAnswering")
                ).replace(/^./u, (letter) => letter.toLocaleUpperCase())}
              </strong>
            }
          >
            <strong>
              {sandboxRemediationCommands(sandboxDetail() ?? "").length
                ? message(
                    sandboxDetail()!.startsWith("AppArmor restricts")
                      ? "installations.sandbox.cause.apparmor"
                      : "installations.sandbox.cause.namespaces",
                  )
                : sandboxDetail()
                  ? message("shell.engine.sandboxReason", {
                      detail: sandboxDetail()!,
                    })
                  : message("shell.engine.sandboxUnavailable")}
            </strong>
            <Show
              when={sandboxRemediationCommands(sandboxDetail() ?? "").length}
            >
              <div class="dinkster-stack">
                <SandboxRemediation detail={sandboxDetail()!} />
              </div>
            </Show>
            <p class="dinkster-description">
              {message("shell.engine.sandboxFix")}
            </p>
          </Show>
          <div class="engine-run-reason-actions">
            <Show
              when={
                props.status.reason?.code === "sandbox-unavailable" &&
                props.onOpenInstallation
              }
            >
              {(open) => (
                <ProductButton
                  icon={Server}
                  onClick={() => {
                    closeReason();
                    open()();
                  }}
                >
                  {message("shell.engine.openInstallation")}
                </ProductButton>
              )}
            </Show>
            <ProductButton
              icon={RotateCw}
              pending={restarting()}
              onClick={() => void restart()}
            >
              {message("shell.engine.restart")}
            </ProductButton>
            <ProductButton
              density="panel"
              icon={ScrollText}
              onClick={() => void showLog()}
            >
              {message("shell.engine.showLog")}
            </ProductButton>
          </div>
        </section>
      </Show>
      <Show when={logOpen()}>
        <EngineLogDialog
          baseUrl={props.baseUrl}
          onDismiss={() => setLogOpen(false)}
        />
      </Show>
    </div>
  );
}

export function EngineLogDialog(props: {
  readonly baseUrl: string;
  readonly onDismiss: () => void;
}) {
  const message = useAppMessage();
  const baseUrl = createMemo(() => props.baseUrl);
  const [log, setLog] =
    createSignal<Awaited<ReturnType<typeof fetchSupervisorEngineLog>>>();
  let request = 0;
  onCleanup(() => {
    request++;
  });
  createEffect(() => {
    const current = ++request;
    setLog(undefined);
    void fetchSupervisorEngineLog(baseUrl()).then((result) => {
      if (current === request) setLog(result);
    });
  });
  return (
    <ProductDialog
      title={message("shell.engine.log")}
      size="wide"
      onDismiss={props.onDismiss}
    >
      <Show
        when={log()}
        fallback={<ProductLoading label={message("shell.engine.loadingLog")} />}
      >
        {(result) => (
          <Switch>
            <Match when={!result().ok}>
              <p role="alert">{message("shell.engine.logUnavailable")}</p>
            </Match>
            <Match when={result().ok}>
              {(() => {
                const tail = result();
                if (!tail.ok) return null;
                return (
                  <>
                    <Show when={tail.truncated}>
                      <p class="dinkster-description">
                        {message("shell.engine.logTruncated")}
                      </p>
                    </Show>
                    <Show
                      when={tail.available}
                      fallback={<p>{message("shell.engine.noLog")}</p>}
                    >
                      <div
                        class="engine-run-log"
                        data-testid="engine-log-content"
                        tabIndex={0}
                        ref={(element) =>
                          queueMicrotask(() => {
                            element.scrollTop = element.scrollHeight;
                          })
                        }
                      >
                        <ProductCodeBlock
                          value={tail.text || message("shell.engine.emptyLog")}
                        />
                      </div>
                      <ProductScrollbar />
                    </Show>
                  </>
                );
              })()}
            </Match>
          </Switch>
        )}
      </Show>
    </ProductDialog>
  );
}
