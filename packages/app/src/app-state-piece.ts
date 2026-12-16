import type { DocumentSession } from "@dinkster/core";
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
 * A part of AppState kept in its own module. The part receives its host
 * here, before its own field initializers run, so an initializer can read
 * the host as it read AppState's fields when it was one of them.
 */
export class AppStatePiece<Host> {
  constructor(protected readonly app: Host) {}
}
