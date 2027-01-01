# Loop and subgraph executable examples

The six workflow JSON files are importable documents, each with one Repeat
region. `expected-results.json` records only deterministic terminal outcomes;
it intentionally excludes job identities, timestamps, cache state, and runtime
fingerprints.

A Repeat region runs one round per element of its element ports (`binding`
pairs several lists by `zip` or `cross`; other inputs reach every round
whole), carries state ports from round to round, and gathers each output into
a list unless its output role says otherwise. Region outputs may use `last` to
return the final body value or typed absence for zero rounds. A region's
`cachePolicy` is `reuse` when omitted; `rerun` bypasses cache reads, writes,
and same-run single-flight reuse for its body occurrences.

The arithmetic bodies use `dinkster.utilities.primitive_int` to bind their typed
integer boundaries into members of the `dinkster.utilities.math_expression`
`values` group.

Follow [Run from source](../../../README.md#run-from-source) for the toolchain
and frozen install. Use a disposable engine that advertises `regions` and
exposes both Utilities nodes above. Run these commands from the frontend root,
replacing port 8765 with your engine port (3639 for the default source launch).
Set `DINKSTER_LIVE_URL` to check compilation and results on the live engine:

```sh
DINKSTER_LIVE_URL=http://127.0.0.1:8765 pnpm --filter @dinkster/client test
```

The browser CPU acceptance imports the documents through the app menu,
confirms their authored region structure, submits the region, and checks the
same result table through the execution store. Leave port 5299 free for the
isolated frontend. The browser tests skip if the engine does not report
region support, including when it is unreachable:

```sh
pnpm --filter @dinkster/ui build:assets
pnpm --filter @dinkster/e2e exec playwright install chromium
DINKSTER_NATIVE_BACKEND=http://127.0.0.1:8765 pnpm --filter @dinkster/e2e exec playwright test --config=playwright.isolated.config.ts tests/executable-examples-live.spec.ts
```
