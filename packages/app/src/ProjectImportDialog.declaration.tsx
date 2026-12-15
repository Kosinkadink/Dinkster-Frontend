import { Show } from "solid-js";
import {
  ProjectImportDialog,
  type ProjectImportKind,
} from "./ProjectImportDialog.js";
import type { AppState, Backend } from "./app-state.js";
import type { PanelDescriptor } from "./panels.js";

export function projectImportPanel(context: {
  app: AppState;
  target: () =>
    | { backend: Backend; project: string; kind: ProjectImportKind }
    | undefined;
}): PanelDescriptor {
  return {
    id: "project-import",
    get title() {
      return context.target()?.kind.title ?? "";
    },
    placement: "modal",
    allowedPlacements: ["modal"],
    order: 18,
    component: () => (
      <Show when={context.target()} keyed>
        {(target) => (
          <ProjectImportDialog
            connection={target.backend.connection}
            project={target.project}
            kind={target.kind}
            onCopy={(record) =>
              context.app.copyProjectLibraryRecord(
                record,
                target.backend.id,
                target.project,
                target.kind.label,
              )
            }
          />
        )}
      </Show>
    ),
  };
}
