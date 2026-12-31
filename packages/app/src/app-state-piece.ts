import type { SchemaRegistry } from "@dinkster/client";
import type {
  ComfyTranslation,
  DocumentSession,
  NormalizedEvent,
} from "@dinkster/core";
import type { Tab } from "./app-state-navigation.js";
import type { Backend } from "./app-state-persistence.js";

/**
 * Tab events that a piece keeping per-tab state handles. AppState calls them
 * on its fixed list of such pieces, in the list's order.
 */
export interface TabLifecycle {
  /** A tab id no longer names this session (the tab closed or was rebound). */
  sessionReleased?(id: string, tab: Tab): void;
  /** A proven continuation swapped the tab's session for `session`. */
  sessionContinued?(
    current: Tab,
    replacement: Tab,
    session: DocumentSession,
    sameDocument: boolean,
    backend: Backend,
  ): void;
  /** The tab's backend now answers for another signed-in person. */
  principalChanged?(tab: Tab): void;
  /** The files on the tab's backend changed. */
  filesChanged?(tab: Tab): void;
}

/**
 * Connection events that a piece keeping per-backend state handles. AppState
 * calls them on its fixed list of such pieces, in the list's order.
 */
export interface BackendLifecycle {
  /** The backend's connection left the connected state. */
  backendDisconnected?(backend: Backend): void;
  /** The backend's connection status changed, to connected or away from it. */
  backendStatusChanged?(backend: Backend): void;
  /** The backend's selected history authority changed. */
  backendHistoryChanged?(backend: Backend): void;
  /** The backend's mounts or library changed; `additionsOnly` when files were only added. */
  backendFilesChanged?(backend: Backend, additionsOnly: boolean): void;
  /** A mount on the backend made progress without changing its files. */
  backendMountProgress?(backend: Backend): void;
  /** The backend published a new node type table; `before` is the one it replaced. */
  backendSchemasLoaded?(
    backend: Backend,
    before: SchemaRegistry | undefined,
  ): void;
  /**
   * An event about one of the backend's executions arrived. The connection's
   * schema change, pack composition and pack failure events do not reach it.
   */
  backendExecutionEvent?(backend: Backend, event: NormalizedEvent): void;
  /**
   * The user removed the backend. Pieces hear this before its supervisor
   * polling stops and its connection disconnects.
   */
  backendRemoved?(backend: Backend): void;
  /**
   * The backend's ComfyUI translation index loaded. AppState awaits each
   * piece in list order before the load ends; `current` turns false once a
   * newer load, a reconnect, a removal or disposal makes this load stale.
   */
  backendTranslationsLoaded?(
    backend: Backend,
    translations: readonly ComfyTranslation[],
    current: () => boolean,
  ): Promise<void> | void;
}

/**
 * A part of AppState kept in its own module. The part receives its host
 * here, before its own field initializers run, so an initializer can read
 * the host as it read AppState's fields when it was one of them.
 */
export class AppStatePiece<Host> {
  constructor(protected readonly app: Host) {}
}
