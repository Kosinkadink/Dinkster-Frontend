# UI invariants (`@dinkster/ui`)

- **Virtualized lists & batched DOM reads:** Mount only near-visible, focused, or revealed `ProductProblems` cards using height placeholders, and queue all scrollbar DOM layout reads through `scheduleMeasurement` (`src/scroll.tsx`) so reads finish in one batch before writes.
