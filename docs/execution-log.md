# Log

## Frozen run view

The snowflake on a run row opens its queued snapshot, including for queued
and running jobs. The tab uses a snowflake too. The quiet canvas line reports
the job state, live-workflow divergence, and progress while running.

A frozen tab allows moving and resizing nodes, collapsing nodes or their
sections, moving groups and reroutes, and navigating, selecting or copying.
These presentation changes last only until the tab closes: they never change
the run snapshot, the live workflow, or a saved file. Reopening the run restores
its original arrangement. Nodes outside the submitted run are dimmed with the
same strength as the live canvas's inactive nodes; scheduled nodes that have
not started yet remain at full strength. Run marks and outlines remain visible.

Values, wires, adding or deleting nodes, bypassing and renaming are refused.
An attempt shows one neutral pointer toast: "Frozen. Open as copy to edit."
Fields and pins do not show edit hover highlights in a frozen tab.

**Open as copy** replaces the frozen tab with an editable workflow named
"<workflow> copy", then "<workflow> copy 2" if that name is already open.
It keeps the current arrangement, pan, zoom and selection. The tab menu's
Duplicate action instead opens a second tab. The run can be opened frozen
again from its row, with its original arrangement.
**Go to live** returns to the source workflow when its tab is still open.
A job submitted by another browser without a retained snapshot cannot be
opened frozen; its snowflake is disabled with an explanatory tooltip.

## Log records

Log is the bottom-zone panel for run records and app activity. Its scope
selector opens on This run when an execution is selected, or App otherwise.
This run shows one execution's backend log records and errors; App shows
frontend and connection events. Clear is available only for App and keeps its
two-press confirmation. Opening a node's log badge selects This run and applies
that node's filter.

Each row keeps a UTC timestamp, a level, the originating node when the record
carries one, and the message. Log
rows are the backend's `node_event`/`log` wire records: explicit
`report_log(level, message)` calls plus captured node stdout, stderr, and
Python logging, at level `info` or `warning` only. Captured rows keep their
origin (`stdout`, `stderr`, `logging`, or `capture`) beside the message. Error
rows are a projection of the run's error report - the same
`ExecutionState.errors` diagnostics that drive node error badges - so an
execution error appears exactly once in the system and the log never carries a
separate error channel. Diagnostics carry no own timestamp; they are ordered
at the run's end time.

Loading and sampling operations keep one row per operation ID within a run
and runtime node. Live sampling updates use the node's step counter. The
result replaces the starting message in place and shows the completion time,
even when another message arrived in between. The node's Info tab, the
filtered Log and the full run Log share these messages. Warnings and failures
remain separate. Progress without an associated operation has its own row.

Log rows missed while the page was not listening are backfilled from the
server's run journal when the server keeps one (a library root is
configured). After a reconnect, reconciliation replays each open run's
journal alongside its job record; after a page reload, the first live event
of a still-running run arriving with a wire sequence past 1 triggers the
same replay. Backfilled rows merge with live rows by each record's per-job
sequence number, so a row is never shown twice. The journal retains operation
boundaries, log-only diagnostics and warnings after a run finishes. Other
info records expire at completion. Servers without a journal show live rows only.

After a reload, opening Run checks the most recent 40 finished runs for
this browser's project and backend. It matches the producing document's
lineage, not the workflow name. Runs with missing or unreadable documents
cannot be attributed. Selecting a run reads its retained journal and any
recorded failure without restoring outputs or changing the live canvas.

The store retains the latest 2000 log records per run in memory. When a run
exceeds that, the oldest records are discarded and the panel shows a
truncation notice with the exact discarded count. Individual messages are
capped at 4096 characters by the client (the backend caps them earlier at
2000).

The Run selector defaults to Current, which follows the selected Runs row
or the active workflow's execution when no row is selected. Choosing another
Runs row returns Log to This run. Snapshot updates to the same run preserve a
manual App scope choice. Picking a specific run in Log pins the view to it,
and a pinned
run that disappears from history falls back to Current. The Node selector
narrows the feed to one node's rows, and the three level toggles (info,
warning, error) hide or show each level independently. A row's node name is a
button that focuses and centers that node on the canvas; names resolve through
run provenance to the document node title, then the schema display name, then
the raw runtime id.

The list starts at the newest row and follows appended rows while the reader
is at the tail. Scrolling upward pauses tail following and reveals a "Jump to
latest" control that resumes it. The scroll region is keyboard focusable and
its text can be selected and copied. An empty run and the no-selection state
each show a deterministic empty message.

Execution log controls, statuses, levels, accessibility names, empty and
truncation messages, and the tail-resume action follow the active locale while
the panel remains mounted. The selected run, node and level filters, tail
position, prompt and node identifiers, timestamps, origins, backend messages,
diagnostics, and canvas focus targets remain unchanged.

## Bottom node badges

Nodes surface the current run's records as tabs on their bottom edge,
left-aligned and flowing right: error, then warning, then info. The error tab
is the run error report's single visual - the same `ExecutionState.errors`
diagnostics the Execution log projects - and shows a count when more than one
diagnostic anchors to the node. On a live tab the error keeps its color only
while the node would run the same way again (`run-problem-standing.ts`);
once it has changed since the run, the node loses its run outline and row
outlines and the tab reads Last run in gray, opening the same popover under
"From the last run. Changed since." The warning tab counts the node's warning log
records; a Log tab marks that the node produced any informational records. Warning and info badges derive from the run's log records, so they
clear when the next run starts, and they follow the view: inside a subgraph
they sit on the inner node that logged, and on the collapsed instance node
when viewed from the parent graph.

Clicking a badge opens a popover. The error popover lists the anchored
diagnostics (exception, hints, traceback, inputs) and offers Dismiss, which
hides that node's error badge until the next run without touching the error
report, and Open in Execution log. The warning and info popovers list the
node's records with timestamps and also link into the Execution log; opening
it selects the Current run and pre-filters the Node selector to that node.
A collapsed subgraph instance aggregates several runtime occurrences, so
opening from its badge filters to all of them at once ("Focused node (N
occurrences)"); picking any node manually returns to the ordinary filter.
Document problem tabs (compile and validation diagnostics) sit in the same
bottom lane after the run's tabs.
