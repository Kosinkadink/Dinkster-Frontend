import { createSignal } from "@dinkster/core";
import { scopedStorageKey } from "./projects.js";

export interface RecentDocument {
  readonly kind: "workflow";
  readonly recordId: string;
  readonly baseUrl: string;
  readonly title: string;
  readonly openedAt: number;
}

/** Saved references only: discarded unsaved edits must never be reopened as recovery. */
export class RecentDocuments {
  private readonly key = scopedStorageKey("dinkster.recentDocuments");
  readonly entries = createSignal<readonly RecentDocument[]>(this.read());

  private read(): readonly RecentDocument[] {
    try {
      const value: unknown = JSON.parse(
        globalThis.localStorage?.getItem(this.key) ?? "[]",
      );
      if (!Array.isArray(value)) return [];
      return value
        .filter(
          (entry): entry is RecentDocument =>
            entry !== null &&
            typeof entry === "object" &&
            entry.kind === "workflow" &&
            typeof entry.recordId === "string" &&
            typeof entry.baseUrl === "string" &&
            typeof entry.title === "string" &&
            Number.isFinite(entry.openedAt),
        )
        .sort((a, b) => b.openedAt - a.openedAt)
        .slice(0, 5);
    } catch {
      return [];
    }
  }

  remember(document: Omit<RecentDocument, "openedAt">): void {
    const next = [
      { ...document, openedAt: Date.now() },
      ...this.read().filter(
        (entry) =>
          entry.kind !== document.kind ||
          entry.baseUrl !== document.baseUrl ||
          entry.recordId !== document.recordId,
      ),
    ].slice(0, 5);
    this.entries.set(next);
    try {
      globalThis.localStorage?.setItem(this.key, JSON.stringify(next));
    } catch {
      /* Browser storage can be unavailable. */
    }
  }
}
