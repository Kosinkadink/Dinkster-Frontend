# Dinkster-Frontend

This repository contains Dinkster's browser editor, workflow compiler and
shared UI. To create workflows, start with the
[Dinkster guide](https://github.com/Kosinkadink/Dinkster) or
[install Desktop](https://github.com/Kosinkadink/Dinkster-Desktop#install-and-open-desktop).
Both include the editor. You only need this checkout to develop the frontend.

## Run from source

Use Git, Node.js 26.15.1 or newer within 26.x and pnpm 11.28.8. With nvm,
run `nvm install` and `nvm use` in this checkout to select the exact Node
version used by CI. Clone `Dinkster` and `Dinkster-Frontend` side by side.
For matching API definitions, use the Dinkster commit named by `DINKSTER_REF`
in [the CI pins](.github/ci-siblings.json).

From their parent directory, start the development engine. On Windows, use
`.\run.ps1 --no-browser` instead. The first run downloads dependencies and
prepares a contributor environment. See the [source quickstart](https://github.com/Kosinkadink/Dinkster/blob/main/docs/quickstart.md)
for platform prerequisites, storage locations and model setup.

```sh
cd Dinkster
./run.sh --no-browser
```

In a second terminal, start from the same parent directory:

```sh
cd Dinkster-Frontend
pnpm install --frozen-lockfile
pnpm --filter @dinkster/app dev --host 127.0.0.1 --strictPort
```

Open `http://127.0.0.1:5199` to see your edits. Vite builds the UI assets
and proxies API requests and events to `http://127.0.0.1:3639` by default.
If you started the engine with another `--port`, set `DINKSTER_NATIVE_BACKEND`
to its full origin before starting Vite. Keep the development server on
loopback: anyone who can reach it can also reach the proxied routes.

## Layout

- `packages/app` hosts the SolidJS editor. `packages/site` contains web pages
  including account and authorization views.
- `packages/core` models and compiles workflow documents. `packages/client`
  handles HTTP, WebSockets and execution state.
- `packages/canvas` renders graphs with Canvas2D. `packages/widgets` registers
  controls. `packages/ui` supplies shared components, styles and fonts.
- `packages/e2e` contains Playwright suites and the [renderer benchmark](packages/e2e/bench/compare.mjs).

For pack authors, see [extension contracts](docs/frontend-extensions.md).
For working examples, see [headless collaboration](docs/examples/headless-collaboration/README.md)
and [loops and subgraphs](docs/examples/loops-and-subgraphs/README.md).

## Development

From the frontend root after the frozen install, run the source checks and
unit tests. `ci:fast` uses Python (`python3` or the `PYTHON` override, 3.12
in CI) and the sibling engine checkout (`../Dinkster` or `DINKSTER_SOURCE_ROOT`).

```sh
pnpm ci:fast
pnpm test
pnpm --filter @dinkster/app build
```

### E2E smoke tests

Use a disposable backend and project. Tests can submit jobs and change
server state. Follow [Testing](docs/testing.md) for the captured packs and
project setup used by CI. The Playwright config defaults to a native engine
on port 8765 and starts fresh frontend servers on 5199 and 5200. Stop your
own Vite session first or set `DINKSTER_E2E_PORT` and
`DINKSTER_E2E_NATIVE_FRONTEND_PORT` to two unused ports.

```sh
pnpm --filter @dinkster/ui build:assets
pnpm --filter @dinkster/e2e exec playwright install chromium
DINKSTER_NATIVE_BACKEND=http://127.0.0.1:8765 pnpm --filter @dinkster/e2e test:e2e
```

`test:e2e` runs `parallel-safe` first, then `backend-serial` with one worker.
Put tests that write shared backend state in `BACKEND_SERIAL_SPECS` in the
[Playwright config](packages/e2e/playwright.config.ts). Use `test:e2e:serial`
to investigate failures or `test:e2e:parallel-only` for the first group.

### Workflow CLI development

`python3 scripts/build_workflow.py --dev` builds the `dinkster-workflow`
wheel on the target platform after the frozen install. Use the exact official
Node distribution in `.nvmrc`, including its license. The wheel embeds the
runtime. Install it alongside Dinkster in a development environment to use
`dinkster workflow check FILE --engine URL --project ID`. Replace `check`
with `run` to submit the workflow to that engine and wait for results.
