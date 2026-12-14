import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type Accessor,
  type JSX,
} from "solid-js";
import Folder from "lucide-solid/icons/folder";
import { fetchRequest, requestFailure } from "@dinkster/client";
import {
  createPageLoad,
  retainedPageRead,
  PageLoadError,
  ProductButton,
  ProductFolderDialog,
  ProductFolderError,
  ProductInlineProblem,
  ProductReservedControl,
  useProductStrings,
  type ProductFolderListing,
  type ProductFolderPlace,
  type ProductFolderSource,
} from "@dinkster/ui";
import { desktopFileBridge } from "./desktop-bridge.js";
import { useAppMessage } from "./locale.js";
import { pageLoadFailure } from "./request-failure.js";

interface FolderPlaces {
  readonly places: readonly {
    readonly kind: "home" | "disk";
    readonly name: string;
    readonly path: string;
    readonly freeBytes: number | null;
  }[];
}

/** Every caller uses the same capability and choice, regardless of its shell. */
export function createFolderChooser(backendUrl: Accessor<string> = () => "") {
  const message = useAppMessage();
  const strings = useProductStrings();
  const page = createPageLoad<{
    readonly native: boolean;
    readonly places: readonly ProductFolderPlace[];
  }>();
  const [initialPath, setInitialPath] = createSignal<string>();
  let abort: AbortController | undefined;
  let finish: ((path: string | undefined) => void) | undefined;
  const close = (path?: string) => {
    const resolve = finish;
    finish = undefined;
    setInitialPath(undefined);
    resolve?.(path);
  };
  const identity = () => ({
    owner: desktopFileBridge() ?? fetch,
    key: new URL(backendUrl() || "/", window.location.href).href.replace(
      /\/$/,
      "",
    ),
  });
  const read = createMemo(() => {
    const base = backendUrl();
    const key = identity();
    return retainedPageRead(key.owner, `folder-places:${key.key}`, async () => {
      abort?.abort();
      const request = new AbortController();
      abort = request;
      try {
        const bridge = desktopFileBridge();
        const url = new URL(base || "/", window.location.href).href;
        const native = bridge
          ? (await bridge.fileCapabilities(url)).nativeFolderChoice
          : false;
        request.signal.throwIfAborted();
        if (native) return { native: true, places: [] };
        const response = await fetchRequest(
          `${base.replace(/\/$/, "")}/supervisor/folders/places`,
          { cache: "no-store", signal: request.signal },
        );
        if (!response.ok) throw await requestFailure(response);
        const body = (await response.json()) as FolderPlaces;
        request.signal.throwIfAborted();
        return {
          native: false,
          places: body.places.map((place) => ({
            path: place.path,
            label: place.name,
            ...(place.freeBytes === null ? {} : { freeBytes: place.freeBytes }),
          })),
        };
      } catch (failure) {
        throw pageLoadFailure(failure, message("folders.choiceFailed"));
      }
    });
  });
  createEffect(() => {
    backendUrl();
    close();
    void page.load(read(), { retainValue: false });
    onCleanup(() => {
      abort?.abort();
      close();
    });
  });
  const source: ProductFolderSource = {
    readIdentity: identity,
    async open(path, nearest, signal) {
      const query = new URLSearchParams({
        path,
        ...(nearest ? { nearest: "true" } : {}),
      });
      const response = await fetchRequest(
        `${backendUrl().replace(/\/$/, "")}/supervisor/folders?${query}`,
        { cache: "no-store", signal: signal ?? null },
      );
      if (!response.ok)
        throw new ProductFolderError(
          response.status === 404 ? "not-found" : "cannot-open",
        );
      return (await response.json()) as ProductFolderListing;
    },
    async create(parent, name) {
      const base = backendUrl();
      const response = await fetchRequest(
        `${base.replace(/\/$/, "")}/supervisor/folders/create`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parent, name }),
        },
      );
      if (!response.ok) throw new Error("Could not make the folder.");
      const created = (await response.json()) as { readonly path: string };
      if (base !== backendUrl()) throw new Error("Folder connection changed.");
      return source.open(created.path, false);
    },
  };
  const retry = () => {
    void page.load(read(), { retainValue: false });
  };
  return {
    ready: () => page.value() !== undefined,
    pending: () => page.pending(),
    error: () => page.error(),
    retry,
    available: () =>
      !page.pending() &&
      !page.error() &&
      Boolean(page.value()?.native || page.value()?.places.length),
    Control: (props: { readonly children: JSX.Element }) => (
      <ProductReservedControl
        visible={Boolean(page.value()?.native || page.value()?.places.length)}
        fallback={
          <Show
            when={page.error()}
            fallback={
              <Show when={page.pending()}>
                <span role="status">{strings.loading}</span>
              </Show>
            }
          >
            {(error) => (
              <ProductInlineProblem
                compact
                message={error().message}
                onRetry={
                  !(error() instanceof PageLoadError) ||
                  (error() as PageLoadError).retryable
                    ? () => {
                        void page.load(read());
                      }
                    : undefined
                }
                retryPending={page.pending()}
              />
            )}
          </Show>
        }
      >
        {props.children}
      </ProductReservedControl>
    ),
    Content: (props: {
      readonly when?: boolean;
      readonly children: JSX.Element;
    }) => props.children,
    Action: (props: {
      readonly label: string;
      readonly density?: "panel";
      readonly disabled?: boolean;
      readonly icon?: typeof Folder;
      readonly onClick: () => void;
    }) => (
      <span class="dinkster-folder-choice-slot">
        <Show
          when={page.error()}
          fallback={
            <Show
              when={page.value() !== undefined}
              fallback={
                <span class="dinkster-description">
                  {message("folders.choiceLoading")}
                </span>
              }
            >
              <Show when={page.value()?.native || page.value()?.places.length}>
                <ProductButton
                  density={props.density ?? "panel"}
                  icon={props.icon ?? Folder}
                  disabled={props.disabled}
                  onClick={props.onClick}
                >
                  {props.label}
                </ProductButton>
              </Show>
            </Show>
          }
        >
          {(failure) => {
            const retryable = () =>
              !(failure() instanceof PageLoadError) ||
              (failure() as PageLoadError).retryable;
            return (
              <ProductInlineProblem
                message={failure().message}
                retryPresentation="text"
                retryPending={page.pending()}
                onRetry={retryable() ? retry : undefined}
              />
            );
          }}
        </Show>
      </span>
    ),
    async choose(path = ""): Promise<string | undefined> {
      if (!page.value() || page.pending() || page.error()) return undefined;
      if (page.value()?.native) {
        const base = backendUrl();
        const result = await desktopFileBridge()!.chooseDirectory(
          new URL(base || "/", window.location.href).href,
        );
        return base === backendUrl() ? result : undefined;
      }
      if (!page.value()?.places.length || finish) return undefined;
      return new Promise((resolve) => {
        finish = resolve;
        setInitialPath(path);
      });
    },
    Dialog: () => (
      <Show when={initialPath() !== undefined}>
        <ProductFolderDialog
          places={page.value()?.places ?? []}
          source={source}
          initialPath={initialPath()!}
          onChoose={close}
          onDismiss={() => close()}
        />
      </Show>
    ),
  };
}
