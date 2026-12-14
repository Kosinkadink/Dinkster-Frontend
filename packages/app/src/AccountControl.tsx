import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type Accessor,
} from "solid-js";
import type { AccountStatus, DinksterConnection } from "@dinkster/client";
import { CircleAlert, ExternalLink, LogIn, X } from "lucide-solid";
import {
  copyText,
  ProductAccountMenu,
  ProductButton,
  ProductCopyButton,
  ProductDialog,
  ProductIcon,
  ProductPanel,
  ProductSignInControl,
} from "@dinkster/ui";
import { useAppMessage } from "./locale.js";
import KeyRound from "lucide-solid/icons/key-round";

type AccountConnection = Pick<
  DinksterConnection,
  | "accountStatus"
  | "startAccountSignIn"
  | "cancelAccountSignIn"
  | "signOutAccount"
  | "accountSignInCode"
>;

/** What the "Sign in" dialog of a machine sign-in shows; undefined while it is closed. */
export type MachineSignInState = "waiting" | "denied" | "expired";

const ACCOUNT_POLL_MS = 2000;

/** The engine's native account session, shared by every control that shows it. */
export interface AccountSession {
  /** Undefined until read; `available` is false while the engine has no account services. */
  readonly status: Accessor<AccountStatus | undefined>;
  readonly pending: Accessor<boolean>;
  /** The sign-in page of a pending sign-in this window started. */
  readonly authorizationUrl: Accessor<string | undefined>;
  /** The "Sign in" dialog of a machine sign-in this window started. */
  readonly machineSignIn: Accessor<MachineSignInState | undefined>;
  /** The code the browser page may ask for, read only after the person asks for it. */
  readonly signInCode: Accessor<
    { readonly code?: string; readonly failed?: true } | undefined
  >;
  signIn(): void;
  cancelSignIn(): void;
  signOut(): void;
  openSignInPage(): void;
  requestSignInCode(): void;
}

export function createAccountSession(
  connection: Accessor<AccountConnection>,
  baseUrl: string,
): AccountSession {
  const [status, setStatus] = createSignal<AccountStatus>();
  const [authorizationUrl, setAuthorizationUrl] = createSignal<string>();
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [signInCode, setSignInCode] = createSignal<{
    readonly code?: string;
    readonly failed?: true;
  }>();
  let generation = 0;
  let refreshing: object | undefined;
  let changing = false;
  let refreshNotified = false;
  let notifications: BroadcastChannel | undefined;
  const accept = (value: AccountStatus): void => {
    const previous = status();
    setStatus(value);
    if (
      previous !== undefined &&
      (previous.signedIn !== value.signedIn ||
        previous.principalRevision !== value.principalRevision)
    )
      notifications?.postMessage(null);
  };
  const report = (error: unknown): void => {
    if (error instanceof DOMException && error.name === "AbortError") return;
    console.error("account request failed", error);
  };
  const request = <T extends AccountStatus>(
    read: () => Promise<T>,
    accept: (value: T) => void,
  ): void => {
    const current = ++generation;
    refreshing = undefined;
    changing = true;
    read()
      .then(
        (value) => {
          if (current === generation) accept(value);
        },
        (error: unknown) => {
          if (current === generation) report(error);
        },
      )
      .finally(() => {
        if (current === generation) {
          changing = false;
          if (refreshNotified) {
            refreshNotified = false;
            refresh();
          }
        }
      });
  };
  const refresh = (): void => {
    if (refreshing || changing) return;
    const current = generation;
    const reading = {};
    refreshing = reading;
    connection()
      .accountStatus()
      .then(
        (value) => {
          if (current === generation) accept(value);
        },
        (error: unknown) => {
          if (current === generation) report(error);
        },
      )
      .finally(() => {
        if (refreshing === reading) refreshing = undefined;
      });
  };
  createEffect(() => {
    const selected = connection();
    generation += 1;
    changing = false;
    refreshNotified = false;
    setStatus(undefined);
    setAuthorizationUrl(undefined);
    setDialogOpen(false);
    const channel =
      typeof globalThis.BroadcastChannel === "function"
        ? new BroadcastChannel(`dinkster-account:${baseUrl}`)
        : undefined;
    notifications = channel;
    // Notifications carry no identity; only the engine's reply can change authority.
    channel?.addEventListener("message", () => {
      if (changing) refreshNotified = true;
      else request(() => selected.accountStatus(), accept);
    });
    request(() => selected.accountStatus(), accept);
    onCleanup(() => {
      generation += 1;
      notifications = undefined;
      channel?.close();
    });
  });
  const pending = () => status()?.signIn === "pending";
  createEffect(() => {
    if (!pending()) setAuthorizationUrl(undefined);
    if (!status()?.available || (!pending() && !status()?.signedIn)) return;
    // Native expiry and sign-out in another window must retire this window's authority too.
    const timer = setInterval(refresh, pending() ? ACCOUNT_POLL_MS : 30_000);
    onCleanup(() => {
      clearInterval(timer);
    });
  });
  const machineSignIn = createMemo((): MachineSignInState | undefined => {
    const current = status();
    if (!dialogOpen() || current === undefined) return undefined;
    if (current.signIn === "pending" && current.machineSignIn !== undefined)
      return "waiting";
    if (current.signIn !== "failed") return undefined;
    return current.signInError === "account-sign-in-denied"
      ? "denied"
      : current.signInError === "account-sign-in-expired"
        ? "expired"
        : undefined;
  });
  // Success, a generic failure, or a cancel elsewhere ends the dialog.
  createEffect(() => {
    if (dialogOpen() && status() !== undefined && machineSignIn() === undefined)
      setDialogOpen(false);
  });
  createEffect(() => {
    if (machineSignIn() !== "waiting") setSignInCode(undefined);
  });
  const open = (url: string): void => {
    window.open(url, "_blank", "noopener");
  };
  return {
    status,
    pending,
    authorizationUrl,
    machineSignIn,
    signInCode,
    signIn() {
      request(
        () => connection().startAccountSignIn(),
        (started) => {
          accept(started);
          setAuthorizationUrl(started.authorizationUrl);
          setSignInCode(undefined);
          setDialogOpen(started.machineSignIn !== undefined);
          open(started.authorizationUrl);
        },
      );
    },
    cancelSignIn() {
      setDialogOpen(false);
      request(() => connection().cancelAccountSignIn(), accept);
    },
    signOut() {
      request(() => connection().signOutAccount(), accept);
    },
    openSignInPage() {
      const url = authorizationUrl();
      if (url !== undefined) open(url);
    },
    requestSignInCode() {
      const selected = connection();
      setSignInCode(undefined);
      selected.accountSignInCode().then(
        (code) => {
          if (connection() === selected && machineSignIn() === "waiting")
            setSignInCode({ code });
        },
        () => {
          if (connection() === selected && machineSignIn() === "waiting")
            setSignInCode({ failed: true });
        },
      );
    },
  };
}

/** A machine sign-in code in groups of four, however the engine grouped it. */
const groupedCode = (code: string): string =>
  code
    .replaceAll("-", "")
    .match(/.{1,4}/g)!
    .join("-");

/**
 * The "Sign in" dialog while a machine sign-in waits for the browser. The
 * code is shown only after the person says the page asks for it, and goes to
 * the clipboard only through Copy. Closing or Cancel ends the sign-in.
 */
export function MachineSignInDialog(props: {
  readonly session: AccountSession;
}) {
  const message = useAppMessage();
  return (
    <Show when={props.session.machineSignIn()}>
      {(state) => (
        <ProductDialog
          title={message("shell.account.signInTitle")}
          testId="machine-sign-in"
          onDismiss={() => props.session.cancelSignIn()}
        >
          <Show
            when={state() === "waiting"}
            fallback={
              <ProductPanel fill="quiet">
                <p class="machine-sign-in-text">
                  {message(
                    state() === "denied"
                      ? "shell.account.signInDenied"
                      : "shell.account.signInExpired",
                  )}
                </p>
              </ProductPanel>
            }
          >
            <ProductPanel fill="quiet">
              <Show
                when={props.session.signInCode()?.code}
                fallback={
                  <>
                    <p class="machine-sign-in-text">
                      {message("shell.account.finishInBrowser")}
                    </p>
                    <span>
                      <ProductButton
                        density="panel"
                        icon={KeyRound}
                        onClick={() => props.session.requestSignInCode()}
                      >
                        {message("shell.account.pageAsksForCode")}
                      </ProductButton>
                    </span>
                    <Show when={props.session.signInCode()?.failed}>
                      <p class="dinkster-field-error" role="alert">
                        <ProductIcon icon={CircleAlert} />
                        {message("shell.account.codeFailed")}
                      </p>
                    </Show>
                  </>
                }
              >
                {(code) => (
                  <>
                    <p class="machine-sign-in-text">
                      {message("shell.account.typeCode")}
                    </p>
                    <span class="machine-sign-in-code">
                      <output class="dinkster-mono">
                        {groupedCode(code())}
                      </output>
                      <ProductCopyButton
                        fill="outline"
                        data-density="panel"
                        label={message("shell.account.copyCode")}
                        copy={() => copyText(code())}
                      />
                    </span>
                  </>
                )}
              </Show>
            </ProductPanel>
            <ProductPanel fill="quiet">
              <p class="machine-sign-in-text" data-quiet>
                {message("shell.account.trustsComputer", {
                  name:
                    props.session.status()?.machineSignIn?.computerName ?? "",
                })}
              </p>
            </ProductPanel>
          </Show>
          <footer class="dinkster-dialog-actions">
            <Show
              when={
                state() === "waiting" &&
                props.session.authorizationUrl() !== undefined
              }
            >
              <div class="dinkster-dialog-secondary-action">
                <ProductButton
                  density="panel"
                  icon={ExternalLink}
                  onClick={() => props.session.openSignInPage()}
                >
                  {message("shell.account.openPageAgain")}
                </ProductButton>
              </div>
            </Show>
            <div class="dinkster-dialog-primary-actions">
              <ProductButton
                icon={X}
                onClick={() => props.session.cancelSignIn()}
              >
                {message("common.cancel")}
              </ProductButton>
              <Show when={state() !== "waiting"}>
                <ProductButton
                  icon={LogIn}
                  fill="solid"
                  onClick={() => props.session.signIn()}
                >
                  {message("shell.account.signInAgain")}
                </ProductButton>
              </Show>
            </div>
          </footer>
        </ProductDialog>
      )}
    </Show>
  );
}

/**
 * The account control: sign in, signing in, or the signed-in account's menu.
 * Hidden while the engine has no account services or its status cannot be read.
 */
export function AccountControl(props: {
  readonly session: AccountSession;
  readonly rail?: boolean;
}) {
  const message = useAppMessage();
  const status = () => props.session.status();
  return (
    <Show when={status()?.available}>
      <Show
        when={status()!.signedIn && !props.session.pending()}
        fallback={
          <ProductSignInControl
            pending={props.session.pending()}
            unavailableReason={
              status()!.signInUnavailableReason ===
              "account-sign-in-requires-engine-machine"
                ? message("shell.account.signInRequiresEngineMachine")
                : ""
            }
            rail={props.rail ?? false}
            onSignIn={() => props.session.signIn()}
            onCancel={() => props.session.cancelSignIn()}
            onOpenSignInPage={
              props.session.authorizationUrl() === undefined
                ? undefined
                : () => props.session.openSignInPage()
            }
          />
        }
      >
        <ProductAccountMenu
          name={status()!.profile?.displayName ?? null}
          email={status()!.profile?.email ?? null}
          rail={props.rail ?? false}
          onSignOut={() => props.session.signOut()}
        />
      </Show>
    </Show>
  );
}
