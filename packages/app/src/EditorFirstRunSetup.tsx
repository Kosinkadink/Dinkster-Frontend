import { createEffect, createSignal, Show } from "solid-js";
import { fetchRequest } from "@dinkster/client";
import { createPageLoad, ProductScrollbar } from "@dinkster/ui";
import { SetupForm, type SetupStatus } from "./SetupForm.js";
import { setupInProgress } from "./setup-job.js";
import { readHomeStatus } from "./shell-route.js";

/**
 * The empty editor and catalog recovery share the process-owned setup flow.
 * The automatic check runs without a loading sign: the empty canvas keeps its
 * hint until the check offers setup.
 */
export function EditorFirstRunSetup(props: {
  readonly backendUrl: string;
  readonly requested?: boolean;
  readonly onComplete?: () => void;
  readonly onStatusChange?: (status: SetupStatus | undefined) => void;
}) {
  const [completed, setCompleted] = createSignal(false);
  const firstRun = createPageLoad<boolean>();
  const read = async (backendUrl: string) => {
    const url = new URL(backendUrl || "/", location.href);
    if (
      url.origin !== location.origin ||
      url.pathname.replace(/\/$/, "") !== ""
    )
      return false;
    try {
      const state = await readHomeStatus();
      if (state === undefined || state.open) return false;
      const installations = await fetchRequest("/supervisor/installations", {
        cache: "no-store",
      });
      if (!installations.ok) return false;
      const rows = await installations.json();
      if (!Array.isArray(rows.installations)) return false;
      return rows.installations.length === 0 || (await setupInProgress());
    } catch {
      return false;
    }
  };
  createEffect(() => {
    const backendUrl = props.backendUrl;
    void firstRun.load(() => read(backendUrl), { loading: false });
  });
  const visible = () =>
    (props.requested === true ||
      (!firstRun.pending() && firstRun.value() === true)) &&
    !completed();
  return (
    <Show when={visible()}>
      <div class="editor-first-run-setup" data-canvas-centre>
        <SetupForm
          surface="editor"
          onStatusChange={props.onStatusChange}
          onInstallation={() => {
            setCompleted(true);
            props.onComplete?.();
          }}
        />
      </div>
      <ProductScrollbar />
    </Show>
  );
}
