import { createSignal, For, onCleanup, Show } from "solid-js";
import Wrench from "lucide-solid/icons/wrench";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Check from "lucide-solid/icons/check";
import {
  createPageLoad,
  retainedPageRead,
  invalidatePageReads,
  ProductButton,
  ProductDialog,
  ProductDisclosure,
  ProductErrorBanner,
  ProductField,
  ProductList,
  ProductListRow,
  ProductNotice,
  ProductPageLoad,
  ProductPageRefreshProblem,
  ProductPanel,
  ProductProjectSection,
  ProductSwitch,
  ProductTable,
  ProductTextInput,
  ProductToast,
} from "@dinkster/ui";
import { fetchRequest, requestFailure } from "@dinkster/client";
import { useAppMessage } from "../locale.js";
import { failureMessage, pageLoadFailure } from "../request-failure.js";
import {
  SandboxRemediation,
  sandboxRemediationCommands,
} from "../SandboxRemediation.js";
import Globe from "lucide-solid/icons/globe";
import Trash2 from "lucide-solid/icons/trash-2";

interface Address {
  readonly address: string;
  readonly source: "pack" | "user";
}

interface Pack {
  readonly pack: string;
  readonly graphicsCard: {
    readonly requested: boolean | null;
    readonly granted: boolean | null;
  };
  readonly internetAddresses: readonly Address[] | null;
}

interface Readiness {
  readonly sandboxPacks: boolean;
  readonly available: boolean;
  readonly detail: string;
  readonly platform?: "windows" | "linux" | "macos" | "linux-wsl" | "unknown";
  readonly mechanism?:
    | "windows-process-container"
    | "bubblewrap"
    | "seatbelt"
    | "unknown";
  readonly status?: "ok" | "unknown" | "failed";
}

const windowsSandbox = (status: Readiness | undefined): boolean =>
  status?.status === "ok" &&
  status.platform === "windows" &&
  status.mechanism === "windows-process-container";

/** Mount separately for each selected root so an old read cannot update another installation. */
export function InstallationSandbox(props: {
  readonly root: string;
  readonly engine: string;
  readonly onRestart?: (() => Promise<void>) | undefined;
  readonly restartDisabled?: boolean;
  readonly onSetupWsl?: (() => void) | undefined;
}) {
  const message = useAppMessage();
  const readiness = createPageLoad<Readiness>();
  const running = createPageLoad<{
    engines: readonly { name: string; state: string; sandboxPacks?: boolean }[];
  }>();
  const packs = createPageLoad<readonly Pack[]>();
  const [changing, setChanging] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [notification, setNotification] = createSignal<{ message: string }>();
  const [opened, setOpened] = createSignal<string>();
  const addressButtons = new Map<string, HTMLButtonElement>();
  let retired = false;
  onCleanup(() => {
    retired = true;
  });
  const query = () =>
    new URLSearchParams({ root: props.root, engine: props.engine });

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetchRequest(`/supervisor/installations/${path}`, {
      ...init,
      cache: "no-store",
    });
    if (!response.ok) throw await requestFailure(response);
    return response.json();
  }
  const readReadiness = retainedPageRead(
    fetch,
    JSON.stringify([
      "installation-sandbox",
      props.root,
      props.engine,
      Boolean(props.onRestart),
    ]),
    async () => {
      return request<Readiness>(
        `sandbox/readiness?${new URLSearchParams({ root: props.root })}`,
      ).catch((failure) => {
        throw pageLoadFailure(
          failure,
          message("installations.sandbox.readFailed"),
        );
      });
    },
  );
  const readRunning = retainedPageRead(
    fetch,
    JSON.stringify(["installation-sandbox-running", props.root, props.engine]),
    async () => {
      return request<{
        engines: readonly {
          name: string;
          state: string;
          sandboxPacks?: boolean;
        }[];
      }>(`facts?${new URLSearchParams({ root: props.root })}`).catch(
        (failure) => {
          throw pageLoadFailure(
            failure,
            message("installations.factsReadFailed"),
          );
        },
      );
    },
  );
  const readPacks = retainedPageRead(
    fetch,
    JSON.stringify(["installation-sandbox-packs", props.root, props.engine]),
    async () => {
      const result = await request<{
        available: boolean;
        packs: readonly Pack[] | null;
        message?: string;
      }>(`packs?${query()}`).catch((failure) => {
        throw pageLoadFailure(
          failure,
          message("installations.sandbox.packsUnavailable"),
        );
      });
      if (!result.available || result.packs === null)
        throw new Error(message("installations.sandbox.packsUnavailable"));
      return result.packs;
    },
  );
  const refresh = () => {
    void packs.load(readPacks);
    if (props.onRestart) void running.load(readRunning);
    return readiness.load(readReadiness);
  };
  void refresh();

  async function dismissAddresses(pack: string) {
    setOpened(undefined);
    await packs.load(readPacks);
    // Refresh replaces the unavailable trigger after native dialog focus restoration.
    // Do not steal focus if the person has already moved to another control.
    if (!retired && !opened() && document.activeElement === document.body) {
      addressButtons.get(pack)?.focus();
    }
  }

  async function change(enabled: boolean) {
    if (changing() || readiness.pending() || readiness.error()) return;
    setChanging(true);
    setError(undefined);
    try {
      await request("sandbox", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: props.root, sandboxPacks: enabled }),
      });
      setNotification({ message: message("installations.sandbox.saved") });
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      // A lost write reply is ambiguous. Reread saved authority rather than retrying the write.
      invalidatePageReads(fetch);
      await refresh();
      setChanging(false);
    }
  }

  const PackTable = (table: { rows: readonly Pack[]; sizing?: boolean }) => (
    <ProductTable
      variant="quiet"
      label={message("installations.sandbox.packs")}
      rows={table.rows}
      columns={[
        {
          label: message("installations.sandbox.pack"),
          cell: (pack) => pack.pack,
        },
        {
          label: message("installations.sandbox.graphics"),
          cell: (pack) =>
            message(
              pack.graphicsCard.requested === null
                ? "installations.sandbox.unknown"
                : pack.graphicsCard.requested
                  ? "installations.sandbox.usesGraphics"
                  : "installations.sandbox.noGraphics",
            ),
        },
        {
          label: message("installations.sandbox.internet"),
          cell: (pack) => (
            <Show
              when={pack.internetAddresses !== null}
              fallback={message("installations.sandbox.unknown")}
            >
              <ProductButton
                density="panel"
                icon={Globe}
                disabled={
                  table.sizing ||
                  changing() ||
                  packs.pending() ||
                  !!packs.error()
                }
                ref={(button) => {
                  if (!table.sizing) addressButtons.set(pack.pack, button);
                }}
                onClick={() => setOpened(pack.pack)}
              >
                {message("installations.sandbox.addresses", {
                  count: pack.internetAddresses!.length,
                })}
              </ProductButton>
            </Show>
          ),
        },
      ]}
    />
  );

  return (
    <ProductProjectSection
      title={message("installations.sandbox.title")}
      asideAfterTitle
      aside={
        <>
          <ProductPageRefreshProblem
            page={readiness}
            read={readReadiness}
            message={message("request.refreshFailed")}
          />
          <ProductPageRefreshProblem
            page={running}
            read={readRunning}
            message={message("request.refreshFailed")}
          />
          <Show
            when={
              readiness.value()?.sandboxPacks &&
              !(
                windowsSandbox(readiness.value()) &&
                !readiness.value()?.available
              )
            }
          >
            <ProductPageRefreshProblem
              page={packs}
              read={readPacks}
              message={message("request.refreshFailed")}
            />
          </Show>
        </>
      }
    >
      <div class="dinkster-stack">
        <Show when={error()}>
          {(failure) => (
            <ProductErrorBanner onDismiss={() => setError(undefined)}>
              {failure()}
            </ProductErrorBanner>
          )}
        </Show>
        <ProductPanel
          fill="quiet"
          fit={
            readiness.value() && !readiness.value()!.available
              ? "message"
              : undefined
          }
        >
          <ProductPageLoad
            page={readiness}
            read={readReadiness}
            presentation="inline"
            feedback={readiness.value() === undefined}
            loadingLabel={message("installations.sandbox.loading")}
          >
            {(status) => {
              const detail = status.detail.trim();
              const windows = windowsSandbox(status);
              const switchAvailable =
                !(windows && !status.available) &&
                (status.available || status.sandboxPacks);
              const optionalUnavailable =
                !windows && !status.available && !status.sandboxPacks;
              const restartRequired = () =>
                running
                  .value()
                  ?.engines.some(
                    (engine) =>
                      engine.name === props.engine &&
                      (engine.state === "ready" ||
                        engine.state === "starting") &&
                      (engine.sandboxPacks === true) !== status.sandboxPacks,
                  );
              const cause = detail.startsWith(
                "pack sandbox requires bubblewrap user and PID namespaces;",
              )
                ? "namespaces"
                : detail.startsWith("AppArmor restricts")
                  ? "apparmor"
                  : detail.startsWith("user namespaces are disabled")
                    ? "namespaces"
                    : detail.startsWith("bwrap not found")
                      ? "bubblewrap"
                      : detail.startsWith(
                            "pack sandbox requires working --disable-userns",
                          )
                        ? "protection"
                        : detail.startsWith("/usr/bin/sandbox-exec is missing")
                          ? "seatbelt"
                          : detail.startsWith("Install an engine before")
                            ? "engineMissing"
                            : detail.startsWith(
                                  "The selected engine could not report",
                                )
                              ? "engineReport"
                              : status.platform === "macos"
                                ? "macos"
                                : "failed";
              const commands = sandboxRemediationCommands(detail);
              const help = () => (
                <>
                  <Show when={optionalUnavailable || commands.length}>
                    <p class="dinkster-description">
                      {message(`installations.sandbox.cause.${cause}`)}
                      <Show when={commands.length}>
                        {" "}
                        {message("installations.sandbox.runCommands")}
                      </Show>
                    </p>
                  </Show>
                  <SandboxRemediation detail={detail} />
                </>
              );
              return (
                <div class="dinkster-stack">
                  <div
                    class={
                      optionalUnavailable
                        ? "dinkster-project-section-header"
                        : "dinkster-actions"
                    }
                  >
                    <Show when={switchAvailable}>
                      <ProductSwitch
                        label={message("installations.sandbox.switch")}
                        checked={status.sandboxPacks}
                        disabled={
                          changing() ||
                          readiness.pending() ||
                          !!readiness.error()
                        }
                        onChange={(next) => {
                          void change(next);
                        }}
                      />
                    </Show>
                    <span>{message("installations.sandbox.switch")}</span>
                    <Show when={optionalUnavailable}>
                      <span class="dinkster-description">
                        {message("installations.sandbox.unavailableComputer")}
                      </span>
                    </Show>
                  </div>
                  <Show
                    when={
                      (windows && !status.available) ||
                      (switchAvailable && !status.sandboxPacks)
                    }
                  >
                    <p class="dinkster-description">
                      {message("installations.sandbox.explanation")}
                    </p>
                  </Show>
                  <Show
                    when={windows && status.available && status.sandboxPacks}
                  >
                    <p class="dinkster-description">
                      {message("installations.sandbox.windowsLimits")}
                    </p>
                  </Show>
                  <Show when={windows && !status.available}>
                    <ProductNotice
                      tone="status"
                      action={
                        <Show
                          when={
                            props.onSetupWsl &&
                            !changing() &&
                            !readiness.pending()
                          }
                        >
                          <ProductButton
                            icon={Wrench}
                            onClick={() => props.onSetupWsl?.()}
                          >
                            {message("installations.sandbox.setupWsl")}
                          </ProductButton>
                        </Show>
                      }
                    >
                      {message("installations.sandbox.windowsUnavailable")}
                    </ProductNotice>
                  </Show>
                  <Show when={optionalUnavailable}>
                    <ProductDisclosure
                      title={message("installations.sandbox.makeAvailable")}
                    >
                      <div class="dinkster-stack">
                        <ProductNotice
                          tone="status"
                          detail={
                            !commands.length ? (
                              <SandboxRemediation detail={detail} />
                            ) : undefined
                          }
                          action={
                            <Show when={!changing() && !readiness.pending()}>
                              <ProductButton
                                icon={RotateCw}
                                onClick={() => {
                                  void refresh();
                                }}
                              >
                                {message("setup.retry")}
                              </ProductButton>
                            </Show>
                          }
                        >
                          {message(`installations.sandbox.cause.${cause}`)}
                          <Show when={commands.length}>
                            {" "}
                            {message("installations.sandbox.runCommands")}
                          </Show>
                        </ProductNotice>
                        <Show when={commands.length}>
                          <SandboxRemediation detail={detail} />
                        </Show>
                      </div>
                    </ProductDisclosure>
                  </Show>
                  <Show
                    when={!status.available && !windows && status.sandboxPacks}
                  >
                    <ProductNotice
                      tone="warning"
                      detail={message("installations.sandbox.blocked")}
                      action={
                        <Show when={!changing() && !readiness.pending()}>
                          <ProductButton
                            icon={RotateCw}
                            onClick={() => {
                              void refresh();
                            }}
                          >
                            {message("setup.retry")}
                          </ProductButton>
                        </Show>
                      }
                    >
                      {message(`installations.sandbox.cause.${cause}`)}
                    </ProductNotice>
                    <Show when={detail}>
                      <ProductDisclosure title={message("setup.details")}>
                        {help()}
                      </ProductDisclosure>
                    </Show>
                  </Show>
                  <Show
                    when={
                      status.sandboxPacks && !(windows && !status.available)
                    }
                  >
                    <ProductPageLoad
                      page={packs}
                      read={readPacks}
                      reserve="list"
                      presentation="inline"
                      feedback={packs.value() === undefined}
                      loadingLabel={message(
                        "installations.sandbox.packsLoading",
                      )}
                      initialReservation={
                        <PackTable
                          sizing
                          rows={Array.from({ length: 5 }, () => ({
                            pack: message("installations.sandbox.pack"),
                            graphicsCard: { requested: true, granted: true },
                            internetAddresses: [],
                          }))}
                        />
                      }
                    >
                      {() => (
                        <Show
                          when={packs.value()?.length}
                          fallback={
                            <p class="dinkster-description">
                              {message("installations.sandbox.noPacks")}
                            </p>
                          }
                        >
                          <PackTable rows={packs.value() ?? []} />
                        </Show>
                      )}
                    </ProductPageLoad>
                  </Show>
                  <Show
                    when={props.onRestart && !(windows && !status.available)}
                  >
                    <ProductPageLoad
                      page={running}
                      read={readRunning}
                      presentation="inline"
                      feedback={running.value() === undefined}
                      loadingLabel={message("installations.sandbox.loading")}
                    >
                      {() => (
                        <Show when={restartRequired()}>
                          <div class="dinkster-installation-restart">
                            <p class="dinkster-description">
                              {message("installations.sandbox.nextStart")}
                            </p>
                            <ProductButton
                              disabled={
                                changing() ||
                                readiness.pending() ||
                                !!readiness.error() ||
                                running.pending() ||
                                !!running.error() ||
                                props.restartDisabled
                              }
                              icon={RotateCw}
                              onClick={async () => {
                                await props.onRestart?.();
                                await refresh();
                              }}
                            >
                              {message("installations.restart.action")}
                            </ProductButton>
                          </div>
                        </Show>
                      )}
                    </ProductPageLoad>
                  </Show>
                </div>
              );
            }}
          </ProductPageLoad>
        </ProductPanel>
      </div>
      <Show when={opened()} keyed>
        {(pack) => (
          <InternetAddresses
            root={props.root}
            engine={props.engine}
            pack={pack}
            onDismiss={() => {
              void dismissAddresses(pack);
            }}
            onSaved={() =>
              setNotification({
                message: message("installations.sandbox.addressSaved"),
              })
            }
          />
        )}
      </Show>
      <ProductToast
        notification={notification()}
        onDismiss={() => setNotification(undefined)}
      />
    </ProductProjectSection>
  );
}

function InternetAddresses(props: {
  readonly root: string;
  readonly engine: string;
  readonly pack: string;
  readonly onDismiss: () => void;
  readonly onSaved: () => void;
}) {
  const message = useAppMessage();
  const page = createPageLoad<readonly Address[]>();
  const [address, setAddress] = createSignal("");
  const [changing, setChanging] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [fieldError, setFieldError] = createSignal<string>();
  let addressInput!: HTMLInputElement;
  const path = `/supervisor/installations/packs/internet?${new URLSearchParams({ root: props.root, engine: props.engine, pack: props.pack })}`;
  const read = retainedPageRead(fetch, path, async () => {
    try {
      const response = await fetchRequest(path, { cache: "no-store" });
      if (!response.ok) throw await requestFailure(response);
      return (
        (await response.json()) as { internetAddresses: readonly Address[] }
      ).internetAddresses;
    } catch (failure) {
      throw pageLoadFailure(
        failure,
        message("installations.sandbox.addressReadFailed"),
      );
    }
  });
  void page.load(read);

  async function change(method: "POST" | "DELETE", value: string) {
    if (changing() || page.pending() || page.error()) return;
    setChanging(true);
    setError(undefined);
    setFieldError(undefined);
    try {
      const response = await fetchRequest(
        "/supervisor/installations/packs/internet",
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            root: props.root,
            engine: props.engine,
            pack: props.pack,
            address: value,
          }),
        },
      );
      if (!response.ok) {
        const failure = await requestFailure(response);
        if (method === "POST" && response.status === 400) {
          setFieldError(failureMessage(failure));
          return;
        }
        throw failure;
      }
      if (method === "POST") setAddress("");
      props.onSaved();
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      invalidatePageReads(fetch);
      await page.load(read);
      setChanging(false);
    }
  }

  return (
    <ProductDialog
      title={message("installations.sandbox.addressTitle", {
        pack: props.pack,
      })}
      growth="down"
      pending={changing()}
      onDismiss={props.onDismiss}
    >
      <Show when={error()}>
        {(failure) => (
          <ProductErrorBanner onDismiss={() => setError(undefined)}>
            {failure()}
          </ProductErrorBanner>
        )}
      </Show>
      <ProductPageLoad
        page={page}
        read={read}
        reserve="list"
        loadingLabel={message("installations.sandbox.addressLoading")}
      >
        {() => (
          <ProductList
            variant="plain"
            label={message("installations.sandbox.internet")}
          >
            <For each={page.value()}>
              {(row) => (
                <ProductListRow
                  title={<span class="dinkster-mono">{row.address}</span>}
                  description={message(
                    row.source === "pack"
                      ? "installations.sandbox.asked"
                      : "installations.sandbox.added",
                  )}
                  action={
                    <ProductButton
                      density="panel"
                      icon={Trash2}
                      intent="remove"
                      disabled={changing() || page.pending() || !!page.error()}
                      onClick={() => {
                        void change("DELETE", row.address);
                      }}
                    >
                      {message("installations.sandbox.remove")}
                    </ProductButton>
                  }
                />
              )}
            </For>
          </ProductList>
        )}
      </ProductPageLoad>
      <form
        class="dinkster-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (changing() || page.pending() || page.error()) return;
          if (!address().trim()) {
            addressInput.focus();
            return;
          }
          void change("POST", address());
        }}
      >
        <ProductField
          label={message("installations.sandbox.newAddress")}
          {...(fieldError() ? { error: fieldError()! } : {})}
        >
          {(attributes) => (
            <div class="dinkster-actions" data-layout="input">
              <ProductTextInput
                {...attributes}
                ref={addressInput}
                value={address()}
                disabled={changing()}
                placeholder={message("installations.sandbox.addressHint")}
                onInput={(event) => {
                  setAddress(event.currentTarget.value);
                  setFieldError(undefined);
                }}
              />
              <ProductButton
                icon={Check}
                type="submit"
                disabled={changing() || page.pending() || !!page.error()}
              >
                {message("installations.sandbox.allow")}
              </ProductButton>
            </div>
          )}
        </ProductField>
      </form>
    </ProductDialog>
  );
}
