import { createEffect, createMemo, createSignal as createSolidSignal, Show, type Accessor } from "solid-js"
import { type CommandOutcome } from "@dinkster/core"
import { currentGraphId, isReadOnlyTab, type AppState, type Tab } from "./app-state.js"
import type { useAppMessage } from "./locale.js"
import { NamePrompt } from "./NamePrompt.js"
import { nodeTitleInvocation } from "./canvas-host-helpers.js"

/** What the canvas name prompts read from CanvasHost. */
export interface CanvasNamePromptsHost {
  readonly props: { readonly app: AppState };
  readonly activeTab: () => Tab | undefined;
  /** The open subgraph path; a change dismisses every prompt. */
  readonly stack: Accessor<readonly string[]>;
  readonly editorViewport: Accessor<{ x: number; y: number; scale: number }>;
  readonly message: ReturnType<typeof useAppMessage>;
}

export interface NetPromptState {
  readonly x: number;
  readonly y: number;
  readonly tab: Tab;
  readonly graphId: string;
  readonly mode: "create" | "rename";
  readonly labelSceneId?: string;
  readonly title?: {
    readonly width: number;
    readonly height: number;
    readonly fontSize: number;
    readonly fitName: true;
    readonly nameAnchor?: "source" | "sink";
  };
  /** create: the output being promoted. */
  readonly source?: { readonly node: string; readonly port: string };
  /** rename: the net being renamed. */
  readonly netId?: string;
  readonly initial: string;
}

export interface GroupPromptState {
  readonly x: number;
  readonly y: number;
  readonly tab: Tab;
  readonly graphId: string;
  readonly title: {
    readonly width: number;
    readonly height: number;
    readonly fontSize: number;
  };
  readonly groupId: string;
  readonly initial: string;
}

export interface NodePromptState {
  readonly x: number;
  readonly y: number;
  readonly title: GroupPromptState["title"];
  readonly nodeId: string;
  readonly initial: string;
  readonly originalTitle: string;
  readonly tab: Tab;
  readonly graphId: string;
  readonly viewGraphId: string;
}

export interface BoundaryPromptState {
  readonly x: number;
  readonly y: number;
  readonly side: "inputs" | "outputs";
  readonly itemId: string;
  readonly initial: string;
}

/**
 * The one-line name prompts the canvas opens over itself: name or rename a
 * net, retitle a group or a node, and rename a subgraph boundary slot. Each
 * owns whether it is open and where, commits through one command, and all
 * of them close when the tab or the open subgraph changes. CanvasHost calls
 * this once during setup, opens a prompt with its setter, and renders the
 * returned prompts.
 */
export function createCanvasNamePrompts(host: CanvasNamePromptsHost) {
  const { props, activeTab, stack, editorViewport, message } = host;
  // -- net name prompt --------------------------------------------------------
  // App-owned text popover for the two net actions that need a name (create,
  // rename). Everything else about nets is plain commands.
  const [netPrompt, setNetPrompt] = createSolidSignal<
    NetPromptState | undefined
  >(undefined);

  const netPromptCommit = (
    name: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = netPrompt();
    const tab = activeTab();
    if (
      !p ||
      !tab ||
      props.app.liveTabContinuing(p.tab.store) !== tab ||
      isReadOnlyTab(tab)
    )
      return;
    const trimmed = name.trim();
    if (trimmed.length === 0) return;
    const graphId = p.graphId;
    if (p.mode === "create" && p.source) {
      return props.app.dispatchTo(tab, {
        command: "net.create",
        params: {
          graphId,
          name: trimmed,
          source: {
            node: p.source.node,
            port: p.source.port,
          },
        },
      });
    } else if (p.mode === "rename" && p.netId !== undefined) {
      return props.app.dispatchTo(tab, {
        command: "net.rename",
        params: { graphId, netId: p.netId, name: trimmed },
      });
    }
  };

  // -- group rename prompt ----------------------------------------------------
  const [groupPrompt, setGroupPrompt] = createSolidSignal<
    GroupPromptState | undefined
  >(undefined);

  const groupPromptCommit = (
    title: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = groupPrompt();
    const tab = activeTab();
    if (
      !p ||
      !tab ||
      props.app.liveTabContinuing(p.tab.store) !== tab ||
      isReadOnlyTab(tab)
    )
      return;
    const trimmed = title.trim();
    if (trimmed.length === 0) return;
    return props.app.dispatchTo(tab, {
      command: "view.setGroupTitle",
      params: { graphId: p.graphId, groupId: p.groupId, title: trimmed },
    });
  };

  // -- node rename prompt -----------------------------------------------------
  // Reuses the same anchored one-line prompt as group rename.
  const [nodePrompt, setNodePrompt] = createSolidSignal<
    NodePromptState | undefined
  >(undefined);

  const nodePromptCommit = (
    title: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = nodePrompt();
    const tab = activeTab();
    if (
      !p ||
      !tab ||
      props.app.liveTabContinuing(p.tab.store) !== tab ||
      isReadOnlyTab(tab) ||
      currentGraphId(tab) !== p.viewGraphId
    )
      return;
    const invocation = nodeTitleInvocation(
      p.graphId,
      p.nodeId,
      title,
      p.originalTitle,
    );
    if (invocation) return props.app.dispatchTo(tab, invocation);
  };

  // -- boundary slot rename prompt --------------------------------------------
  // Same shape as the group prompt. Committing an empty string CLEARS the
  // display name (the slot falls back to its stable item id).
  const [boundaryPrompt, setBoundaryPrompt] = createSolidSignal<
    BoundaryPromptState | undefined
  >(undefined);

  const boundaryPromptCommit = (
    name: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = boundaryPrompt();
    const tab = activeTab();
    if (!p || !tab || isReadOnlyTab(tab)) return;
    return props.app.dispatchTo(tab, {
      command: "boundary.renameItem",
      params: {
        graphId: currentGraphId(tab),
        side: p.side,
        itemId: p.itemId,
        displayName: name.trim(),
      },
    });
  };

  // Tab or graph navigation dismisses any pending name editors: the prompts
  // are anchored to a menu position that no longer means anything.
  const promptActiveTab = createMemo(activeTab, undefined, {
    equals: (previous, next) =>
      previous === next ||
      (previous !== undefined &&
        next !== undefined &&
        props.app.liveTabContinuing(previous.store) === next),
  });
  createEffect(() => {
    promptActiveTab();
    stack();
    setNetPrompt(undefined);
    setGroupPrompt(undefined);
    setNodePrompt(undefined);
    setBoundaryPrompt(undefined);
  });
  const prompts = () => (
    <>
      <Show when={netPrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={
              p.mode === "rename"
                ? p.x * editorViewport().scale + editorViewport().x
                : p.x
            }
            y={
              p.mode === "rename"
                ? p.y * editorViewport().scale + editorViewport().y
                : p.y
            }
            {...(p.title === undefined
              ? {}
              : { title: { ...p.title, scale: editorViewport().scale } })}
            testid="net-prompt"
            placeholder={
              message(p.mode === "create" ? "canvas.net.namePlaceholder" : "canvas.net.newNamePlaceholder")
            }
            initial={p.initial}
            onCommit={netPromptCommit}
            onCancel={() => setNetPrompt(undefined)}
          />
        )}
      </Show>

      <Show when={groupPrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={p.x * editorViewport().scale + editorViewport().x}
            y={p.y * editorViewport().scale + editorViewport().y}
            title={{ ...p.title, scale: editorViewport().scale }}
            testid="group-prompt"
            placeholder={message("canvas.groupTitle")}
            initial={p.initial}
            onCommit={groupPromptCommit}
            onCancel={() => setGroupPrompt(undefined)}
          />
        )}
      </Show>

      <Show when={nodePrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={p.x * editorViewport().scale + editorViewport().x}
            y={p.y * editorViewport().scale + editorViewport().y}
            title={{ ...p.title, scale: editorViewport().scale }}
            testid="node-prompt"
            placeholder={message("canvas.nodeTitle")}
            initial={p.initial}
            onCommit={nodePromptCommit}
            onCancel={() => setNodePrompt(undefined)}
          />
        )}
      </Show>

      <Show when={boundaryPrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={p.x}
            y={p.y}
            testid="boundary-prompt"
            placeholder={message("canvas.boundaryNamePlaceholder", { id: p.itemId })}
            initial={p.initial}
            onCommit={boundaryPromptCommit}
            onCancel={() => setBoundaryPrompt(undefined)}
          />
        )}
      </Show>
    </>
  );
  return {
    netPrompt,
    setNetPrompt,
    groupPrompt,
    setGroupPrompt,
    nodePrompt,
    setNodePrompt,
    boundaryPrompt,
    setBoundaryPrompt,
    prompts,
  };
}
