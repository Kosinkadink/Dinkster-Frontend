# Frontend distributions

The workspace `package.json` owns the frontend version, independently of the engine and Desktop versions. Stable versions use `X.Y.Z`. Increase the patch version for compatible fixes, the minor version for compatible features, and the major version for breaking frontend behavior. Development builds use `X.Y.(Z+1).devN`, where `N` is `git rev-list --count HEAD` from the full source history. Building this version does not publish it.

`frontend-release.json` declares the inclusive range of engine schema API versions the release supports. This is the engine's `schemaWire` contract, not the engine package version or worker protocol. Change the range only when the frontend can use those schema versions.

After building the application and site, `python scripts/build_release.py` writes a platform-independent `dinkster_frontend-X.Y.Z-py3-none-any.whl`, `frontend-manifest.json`, and `SHA256SUMS` under `dist/`. Pass `--tag vX.Y.Z` to validate a tag against the package version, or `--dev` to build the development version. Neither option uploads files or creates a release.

The wheel contains `dinkster_frontend/static/` with the built application, site and canonical branding, plus `dinkster_frontend/manifest.json` with the version, source commit and engine API range. It has no Python dependencies. The external manifest also names the wheel's filename, byte size and SHA-256. Consumers verify that digest before opening the wheel and check the embedded version and API range before using its assets.

## GitHub staging is not PyPI publication

[`stage-editor.yml`](../.github/workflows/stage-editor.yml) builds the application and site on pushes to `main`, then uploads the development editor wheel and matching universal `dinkster-workflow` compiler payload as the GitHub Actions artifact `editor`. It also stages `node-declaration-preview-VERSION` tags after checking the declaration-source ancestry and exact development version. It does not publish to PyPI or create provenance tags or GitHub releases.

[`stage-runtime.yml`](../.github/workflows/stage-runtime.yml) separately stages platform-specific `dinkster-workflow-runtime` wheels as `runtime-OS` artifacts when its runtime inputs change on `main` or `feature/node-declaration`. The editor's matching compiler payload pins this runtime exactly; an unchanged runtime can be reused across editor versions.

[`ci.yml`](../.github/workflows/ci.yml) also archives the tested application bundle after its required checks pass on main pushes and pull requests. The job named "Publish the tested frontend bundle" uploads a GitHub Actions artifact, not a PyPI package. See [Frontend bundle artifacts](bundle-artifact.md) for its manifest, digest and 90-day retention. Staged artifacts remain subject to GitHub retention; a staged build is not an installed or publicly released version.

## Manual publication is restricted to frozen files

The current [`release.yml`](../.github/workflows/release.yml) is not a general release pipeline. Its publication job runs only on manual dispatch from protected `main`, on the first attempt, with the exact approved qualification-inventory SHA-256. It checks out a fixed retained commit and verifies four frozen 0.1.3 wheels without rebuilding: one editor and three platform-specific compiler wheels.

The dispatch selects either `dinkster-workflow` or `dinkster-frontend`, using that project's `pypi-dinkster-workflow` or `pypi-dinkster-frontend` environment. It requires the selected project's 0.1.3 version to be absent from PyPI before upload. It cannot publish the current staged development pair or an arbitrary stable version, and it does not create GitHub releases. Main pushes and stable or preview tags do not trigger this publication job. Pull request jobs only build, test and upload GitHub artifacts. Any publication still requires separate release approval.

## Desktop bundles its own shared UI pin

Desktop's [`scripts/prepare-frontend.mjs`](https://github.com/Kosinkadink/Dinkster-Desktop/blob/main/scripts/prepare-frontend.mjs) verifies the wheel named by its own `scripts/frontend-release.json` pin, including size, SHA-256, version, schema API range and shared site/chrome file digests. It copies the application, shared site/chrome and branding into Desktop's build resources without rebuilding the frontend.

Desktop packages those resources in its own installer. Updating an installation's editor/compiler pair does not replace that separately bundled shared UI; changing it requires a Desktop build with the intended frontend pin. Frontend staging or publication alone does not update an existing Desktop installer.

## Isolated workflow builds

Use `python scripts/build_workflow_parts.py runtime --output wheelhouse` on each target with the official Node distribution from `.nvmrc`. The private `dinkster-workflow-runtime` wheel owns only the fixed-entry executable and its metadata and licenses. Its version follows Node with a post release for changes to the entry. Reuse the verified wheel for that version and platform across editor builds.

After `pnpm install --frozen-lockfile`, run `python scripts/build_workflow_parts.py payload --dev --output wheelhouse` once per development editor version. The universal `dinkster-workflow` wheel pins the runtime exactly. Both install in platlib under distinct directories. The matching engine launcher passes the payload's installed SHA-256 from RECORD before the CLI arguments. The executable reads only its fixed sibling payload and checks those bytes before execution.

Use a disposable environment with the matching launcher. Install offline with `python -m pip install --no-index --find-links wheelhouse --require-hashes -r pins.txt`, where the trusted pins cover both wheels and their exact versions and SHA-256 hashes. RECORD checks detect installed file corruption; they do not authenticate the publisher. Upgrade or roll back the launcher and its matching compiler together. These builds are separate from the release uploads.
