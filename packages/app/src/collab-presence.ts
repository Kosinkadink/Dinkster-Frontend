/**
 * Ephemeral presence for shared sessions (docs/collaboration.md): what each
 * participant is pointing at and has selected, broadcast over the collab
 * WS presence frames the backend relays to OTHER subscribers and never
 * stores.
 *
 * The payload is opaque Json to both the backend and the core session, so
 * its schema is owned by @dinkster/client and versioned independently of the
 * op envelope: a frame whose shape this build does not understand is noise,
 * dropped without error - presence is noise-tolerant fan-out end to end.
 *
 * Ownership: one PresenceChannel (@dinkster/client) per shared-tab
 * membership, created and disposed with it (CollabTabState). CanvasHost
 * feeds the local side (pointer, selection, current graph) and projects the
 * remote side into the renderer; the channel owns throttling, heartbeat,
 * validation, and expiry so neither the host nor the renderer grows timer
 * state. This module keeps what only the app draws: actor colors, labels,
 * and the projection into the canvas.
 */
import type {
  PresenceChannel,
  PresenceIdentity,
  RemotePresence,
} from "@dinkster/client";
import { t, type MessageParams } from "@dinkster/core";

/**
 * Deterministic per-actor color: same actor renders the same hue in every
 * participant's canvas with no coordination. FNV-1a over the id -> hue.
 */
export function actorColor(actorId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < actorId.length; i++) {
    h ^= actorId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `hsl(${(h >>> 0) % 360} 70% 55%)`;
}

export function actorLabel(
  actorId: string,
  identity: PresenceIdentity | undefined,
  message: (key: string, params?: MessageParams) => string = t,
): string {
  if (identity?.displayName?.trim()) return identity.displayName;
  if (identity?.kind === "agent") return actorId.slice(0, 6);
  return identity?.guestNumber !== undefined && (identity.guestCount ?? 0) > 1
    ? message("collab.guest.numbered", { number: identity.guestNumber })
    : message("collab.guest");
}

/**
 * Keep one remote-presence projection bound across unrelated host updates.
 * Local document commits and local gesture completion do not change either
 * the membership channel or graph, so rebinding them must be a no-op: a
 * transient empty projection would erase another actor's live gesture.
 */
export class PresenceProjector {
  private channel: PresenceChannel | undefined;
  private graph: string | undefined;
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly project: (
      remotes: ReadonlyMap<string, RemotePresence>,
      graph: string | undefined,
    ) => void,
  ) {}

  bind(channel: PresenceChannel | undefined, graph: string | undefined): void {
    if (this.channel === channel && this.graph === graph) return;
    this.unsubscribe?.();
    this.channel = channel;
    this.graph = graph;
    if (channel === undefined || graph === undefined) {
      this.unsubscribe = undefined;
      this.project(new Map(), undefined);
      return;
    }
    this.project(channel.remotes.get(), graph);
    this.unsubscribe = channel.remotes.subscribe((remotes) =>
      this.project(remotes, graph),
    );
  }

  /** Re-project after the renderer's scene changes, without rebinding. */
  refresh(): void {
    if (this.channel === undefined || this.graph === undefined) return;
    this.project(this.channel.remotes.get(), this.graph);
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.channel = undefined;
    this.graph = undefined;
    this.project(new Map(), undefined);
  }
}
