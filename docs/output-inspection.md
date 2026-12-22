# Output inspection

Runs combines execution rows and output previews. This workflow is the
default scope and lists the active workflow's executions. Selecting a run
also selects it in Log and in loop iteration inspection. All workflows shows
browser queued/running runs followed by backend stored finished runs, retaining
search, paging, open, resubmit, delete and immediate Clear finished actions. Clearing
or deleting confirmed-absent stored records removes their finished runs from
both scopes without clearing canvas results. Queued and running runs stay.
Clear finished covers every workflow on that backend without asking;
saved files stay, because history deletion removes records, not files. Legacy
backends use browser execution history instead.

Each run has one thumbnail row with up to three previews. The overflow count
opens the existing image viewer in Grid mode; a thumbnail opens it in Single
mode. Details keeps run metadata, output identities, saved files and typed
media inspection below the row. Failures retain their full error message in
Details even when the run produced no images. Execution updates keep the
same run's Details open and preserve media inspection state. The separate
Outputs panel is removed.

Runs binds file pictures to the execution owner's [asset view](in-node-preview.md#reading-a-preview)
and asks that owner's values client for tensor renditions. A removed backend
can still own historical runs. Reopened viewer tabs check saved digests on
their original backend before attaching fresh views.

Each output card preserves inventory order and shows the backend and execution
identity, runtime node, output ID, one-based descriptor position, content-addressed
asset or server-rendition source, image kind, media type, complete name or digest,
and observed browser availability. Complete identifiers wrap; they are not
replaced by ordinals, thumbnails, dots, or color.

Recorded native values also offer [typed media inspection](media-inspection.md)
through the execution owner's values API. Nonblocking alpha and mask warnings
name their runtime node and affected ports. Metadata reads do not download media.

Saved files also show their written paths, runtime nodes and media types from
the execution's saved artifacts, even when a save node returns no ASSET output.
Different written paths remain separate when their content digests match.
A path already shown by an image ASSET card is not repeated in the saved-file
section. Preview renditions do not imply a written file or an output path.

The saved-image viewer offers Show in folder only in Desktop, when the
execution owner's running backend advertises native reveal. The rail and canvas
viewer use that same owner, not the currently selected backend. Reveal sends
only the asset digest and current project identity; the shell verifies a local
copy before opening the file manager (the containing folder on Linux). Browsers,
remote or disconnected owners, and unsaved preview renditions do not offer the
action. Native refusal shows an error without exposing operator paths.

Persisted job completion refreshes output descriptors as well as artifacts.
An earlier engine completion notification can arrive before those results are
stored; that early empty read does not make the final output inventory empty.

The rail distinguishes no selected execution, queued/running output wait,
completed-output loading, completed empty output, execution failure, removed
owner, checking media, available media, and unavailable media. A removed owner
does not suppress retained output URLs, so an item can truthfully show both
owner removal and successful media availability.

Opening a card or the canvas output pager uses the same read-only modal. Single
mode retains previous/next and Arrow-key paging plus fit, 100%, and 25%-400%
zoom. Grid mode shows the selected item with `aria-pressed` and visible text.
Canvas viewer mode, grid page, and comparison selections survive backend
metadata and schema refreshes while the same output remains selected.
Escape, Close, and backdrop dismissal restore the rail card or canvas pager
focus. Inventory replacement closes a stale viewer; a shrinking inventory
clamps its selected index. Narrow and browser CSS-zoom layouts keep the media
and a separately scrollable identity tail inside the modal.

Recorded media previews in nodes and App View can be downloaded with the
backend artifact name or a rendition-derived filename. Outputs cannot be
edited, deleted, reordered, ranked, or persisted from these surfaces. Assets
browsing, acquisition, backend DTOs, execution selection, and generic
collection behavior remain separate owners.

Focused coverage lives in `packages/app/test/executed-image-inventory.test.ts`,
`packages/app/test/ExecutedImageViewer.dom.test.tsx`, and
`packages/app/test/node-output-pager.dom.test.tsx`. The isolated Chromium proof
in `packages/e2e/tests/assets-output-preview.spec.ts` covers lifecycle states,
long identities, unavailable media, owner removal, focus, replacement and
shrink behavior, narrow layout, reduced motion, and 200% CSS zoom.
