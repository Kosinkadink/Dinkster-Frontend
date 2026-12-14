import { createSignal, Show } from "solid-js";
import Trash2 from "lucide-solid/icons/trash-2";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Eye from "lucide-solid/icons/eye";
import { formatByteSize } from "@dinkster/core";
import { fetchRequest, requestFailure } from "@dinkster/client";
import {
  createPageLoad,
  ProductButton,
  ProductDialog,
  ProductErrorBanner,
  ProductPageLoad,
  ProductPanel,
  ProductPath,
  ProductProjectSection,
} from "@dinkster/ui";
import { useAppMessage } from "../locale.js";
import type {
  createInstallationJobs,
  InstallationRefusal,
} from "./InstallationRestore.js";

interface RemovalPlan {
  readonly id: string;
  readonly sizeBytes: number | null;
  readonly retainedSharedSoftware: readonly {
    readonly installations: readonly {
      readonly root: string;
      readonly name: string;
    }[];
  }[];
  readonly refusal: InstallationRefusal | null;
}

export function InstallationRemove(props: {
  readonly root: string;
  readonly name: string;
  readonly running: boolean;
  readonly jobs: ReturnType<typeof createInstallationJobs>;
  readonly onDismiss: () => void;
}) {
  const message = useAppMessage();
  const page = createPageLoad<RemovalPlan>();
  const [invalid, setInvalid] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const read = async () => {
    setInvalid(true);
    setError(undefined);
    try {
      const response = await fetchRequest(
        "/supervisor/installations/remove/plan",
        {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ root: props.root }),
        },
      );
      if (!response.ok)
        throw await requestFailure(response, true, { logDetail: true });
      const result = (await response.json()) as { plan: RemovalPlan };
      await props.jobs.refresh();
      setInvalid(false);
      return result.plan;
    } catch {
      throw new Error(message("installations.remove.readFailed"));
    }
  };
  const apply = async () => {
    const plan = page.value();
    if (
      !plan ||
      plan.refusal ||
      invalid() ||
      page.pending() ||
      page.error() ||
      props.jobs.blocked()
    )
      return;
    if (await props.jobs.start({ operation: "remove", planId: plan.id }))
      props.onDismiss();
    else {
      setInvalid(true);
      setError(
        message(
          props.jobs.refusal()?.code === "plan-changed"
            ? "installations.remove.changed"
            : "installations.remove.failed",
        ),
      );
    }
  };
  const sharedNames = (plan: RemovalPlan) =>
    [
      ...new Map(
        plan.retainedSharedSoftware.flatMap((item) =>
          item.installations.map(
            (installation) => [installation.root, installation.name] as const,
          ),
        ),
      ).values(),
    ]
      .map((name) => `"${name}"`)
      .join(", ");
  void page.load(read);
  return (
    <ProductDialog
      title={message("installations.remove.title", { name: props.name })}
      pending={props.jobs.changing()}
      onDismiss={props.onDismiss}
      action={
        <ProductButton
          icon={Trash2}
          intent="remove"
          fill="solid"
          disabled={
            !page.value() ||
            Boolean(page.value()?.refusal) ||
            invalid() ||
            page.pending() ||
            Boolean(page.error()) ||
            props.jobs.blocked()
          }
          onClick={() => {
            void apply();
          }}
        >
          {message(
            props.running
              ? "installations.remove.stopAndRemove"
              : "installations.remove.apply",
          )}
        </ProductButton>
      }
    >
      <Show when={error()}>
        {(problem) => (
          <ProductErrorBanner onDismiss={() => setError(undefined)}>
            {problem()}
          </ProductErrorBanner>
        )}
      </Show>
      <Show when={props.jobs.page.error()}>
        <p class="dinkster-description">
          {message("installations.jobs.unresolved")}
        </p>
        <ProductButton
          icon={RotateCw}
          disabled={props.jobs.page.pending()}
          onClick={() => {
            void props.jobs.refresh();
          }}
        >
          {message("setup.retry")}
        </ProductButton>
      </Show>
      <Show
        when={
          (invalid() || page.value()?.refusal) &&
          !page.pending() &&
          !page.error()
        }
      >
        <ProductButton
          icon={Eye}
          disabled={props.jobs.changing()}
          onClick={() => {
            void page.load(read);
          }}
        >
          {message("installations.remove.review")}
        </ProductButton>
      </Show>
      <ProductPageLoad
        page={page}
        read={read}
        loadingLabel={message("installations.remove.loading")}
      >
        {(plan) => (
          <div class="dinkster-page-load-content">
            <Show when={plan.refusal}>
              <p class="dinkster-description">
                {message("installations.remove.unsafe")}
              </p>
            </Show>
            <ProductPanel fill="quiet">
              <ProductProjectSection
                title={message("installations.remove.deleted")}
              >
                <div class="dinkster-row-copy">
                  <div class="dinkster-project-section-header">
                    <span>
                      {message(
                        plan.retainedSharedSoftware.length
                          ? "installations.remove.exclusiveSoftware"
                          : "installations.remove.software",
                      )}
                    </span>
                    <Show when={plan.sizeBytes !== null}>
                      <span class="dinkster-metadata">
                        {formatByteSize(plan.sizeBytes!)}
                      </span>
                    </Show>
                  </div>
                  <ProductPath value={props.root} />
                </div>
              </ProductProjectSection>
            </ProductPanel>
            <ProductPanel fill="quiet">
              <ProductProjectSection
                title={message("installations.remove.kept")}
              >
                <div class="dinkster-row-copy">
                  <Show when={plan.retainedSharedSoftware.length}>
                    <p class="dinkster-description">
                      {message("installations.remove.shared", {
                        names: sharedNames(plan),
                      })}
                    </p>
                  </Show>
                  <p class="dinkster-description">
                    {message("installations.remove.userFiles")}
                  </p>
                </div>
              </ProductProjectSection>
            </ProductPanel>
          </div>
        )}
      </ProductPageLoad>
    </ProductDialog>
  );
}
