# Dinkster-Frontend

The editor comes with Dinkster. Download the **Desktop 0.2.10-rc.4 preview**
for your computer:

- [Windows x64 with NVIDIA CUDA](https://github.com/Kosinkadink/Dinkster-Desktop/releases/download/desktop-v0.2.10-rc.4/Dinkster-0.2.10-rc.4-Setup.exe)
- [Linux x64 with NVIDIA CUDA](https://github.com/Kosinkadink/Dinkster-Desktop/releases/download/desktop-v0.2.10-rc.4/Dinkster-0.2.10-rc.4-linux-x86_64.AppImage)
- [macOS 14+ on Apple Silicon with MPS](https://github.com/Kosinkadink/Dinkster-Desktop/releases/download/desktop-v0.2.10-rc.4/Dinkster-0.2.10-rc.4-macos-arm64.zip)

Follow [Desktop setup](https://github.com/Kosinkadink/Dinkster-Desktop#install-and-open-desktop),
confirm the GPU build in Home and open a project. Import the
[first-image workflow](https://github.com/Kosinkadink/Dinkster/blob/main/docs/quickstart-sd15.json)
and choose **Run**. Use **Updates** in Home to review app and engine updates
separately. Stable does not offer preview builds. See the
[Dinkster guide](https://github.com/Kosinkadink/Dinkster) for model setup and
browser installation. You only need this checkout to develop the frontend.

## Run from source

Use Git, Node.js 26.15.1 or newer within 26.x and pnpm 11.28.8. With nvm,
run `nvm install` and `nvm use` in this checkout to select the exact Node
version used by CI. Clone `Dinkster` and `Dinkster-Frontend` side by side.
For matching API definitions, use the Dinkster commit named by `DINKSTER_REF`
in [the CI pins](.github/ci-siblings.json).

Install [uv](https://docs.astral.sh/uv/getting-started/installation/). From
the parent directory, prepare and start a development engine. The example
uses Linux with NVIDIA CUDA. Replace `linux-nvidia` with `win-nvidia` on
Windows or `mac-arm64` on Apple Silicon. For older NVIDIA hardware on Windows,
check the [driver requirements](https://github.com/Kosinkadink/Dinkster/blob/main/docs/environments-and-updates.md#choosing-the-nvidia-variant)
before selecting `win-nvidia-cu126`. Setup downloads the dependencies.

```sh
cd Dinkster
uv run --no-project python scripts/develop.py setup --variant linux-nvidia --yes
uv run --no-project python scripts/develop.py start --port 3639 --yes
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

Check PyPI for published versions. The December 28, 2026 release paired
[dinkster-frontend 0.1.3](https://pypi.org/project/dinkster-frontend/0.1.3/)
with [dinkster-workflow 0.1.3](https://pypi.org/project/dinkster-workflow/0.1.3/).
The [GitHub v0.1.1 release](https://github.com/Kosinkadink/Dinkster-Frontend/releases/tag/v0.1.1)
predates that pair. The version in [package.json](package.json) tracks
development. See [release artifacts](docs/releases.md) for the distinction
between a tested bundle and a published wheel.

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

## Acknowledgements

The [workflow importer](docs/comfyui-workflow-translation.md) reads the
[LiteGraph](https://github.com/jagenjo/litegraph.js) format as saved by the
[ComfyUI frontend](https://github.com/Comfy-Org/ComfyUI_frontend/tree/96f4a09a570d1bca4cd10c8407ed8e5c20a23875).
It translates Set/Get pairs from [Kijai's KJNodes](https://github.com/kijai/ComfyUI-KJNodes)
and resolved connections from [Chris Goringe's Use Everywhere](https://github.com/chrisgoringe/cg-use-everywhere).
[Comfy-Org's workflow templates](https://github.com/Comfy-Org/workflow_templates)
provided the [nested subgraph fixtures](packages/core/fixtures/workflows/official-subgraphs/README.md).

[rgthree's Fast Muter and Fast Bypasser](https://github.com/rgthree/rgthree-comfy)
helped us design controls for groups of nodes. Live previews in
[Kosinkadink's VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite)
informed the built-in preview system. The [extension design](docs/architecture.md)
also considers use cases from [Custom Scripts by pythongosssss](https://github.com/pythongosssss/ComfyUI-Custom-Scripts).

The editor uses SolidJS for the interface, Lucide for icons, uFuzzy for
search, three.js and Spark for 3D previews, and noble-hashes for hashing.
[Noto](packages/app/public/fonts/LICENSE) supplies interface fonts and
[Outfit](branding/sources/font-license-and-sources.md) informed the wordmark.
The workflow CLI embeds the Node.js runtime.

Dinkster maintains this editor independently. Send fixes and proposals here.
See [Contributing](CONTRIBUTING.md) and the [project license](LICENSE).
