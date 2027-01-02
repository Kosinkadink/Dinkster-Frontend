# Dinkster-Frontend guidance

## Documentation and style

- Keep docs concise and current: edit existing facts in place when behavior changes; keep plans, handoffs, and progress tracking in GitHub issues and PRs.
- Use plain 7-bit ASCII in code, comments, commits, PRs, and docs (locale resource files `en.json` and `zh.json` are the only locale catalogs; adding another locale requires a user ruling).
- Comments explain non-obvious invariants and constraints without temporary planning jargon or history narratives.

## Where things go

Each entry names the one place for a kind of change and the check in `pnpm ci:fast` that fails when it goes elsewhere. When a seam does not fit, extend the seam in the same pull request instead of going around it.

- **A panel:** one module that exports the component and its descriptor factory; `App.tsx` only lists the factory. `pnpm check:panel-declarations`.
- **A tab kind (a page, or a document that opens as tabs):** one module with a page descriptor, registered with `app.pages.register`. The page tab host (`packages/app/src/page-tabs.tsx`) owns tab identity, opening, closing, restore, and save routing. `pnpm check:tab-kinds`.
- **A request to the engine:** the route's area client; see Engine HTTP requests. `pnpm check:engine-requests`.
- **Any other network transport (`fetch`, `WebSocket`, `EventSource`, `XMLHttpRequest`):** `packages/client/src` only. `pnpm check:network-boundaries`.
- **Engine data a view holds:** `dataRead` against a kind in `DATA_DOMAINS` (`packages/app/src/data-invalidation.ts`), which lists the events that make each kind old; report a local write with `dataChanged`. `pnpm check:data-reads`.
- **Displayed text:** use a locale key, with a whole parameterized message for a sentence that has values. Never-translated protocol tokens, product/platform names, and unit symbols are string constants in `@dinkster/core/display-tokens`. A string with no letter (punctuation, a separator, a number or clock format) is not text: write it inline, never as a constant. `pnpm check:ui-strings`.
- **Browser storage (`localStorage`, `sessionStorage`, `indexedDB`):** the storage modules listed in `scripts/check-browser-storage.mjs`; components call their helpers. `pnpm check:browser-storage`.
- **App state that a tab or an engine owns:** a piece of `AppState` in its own module. A piece holding per-tab state implements `TabLifecycle` and joins `tabPieces`; one holding per-engine state implements `BackendLifecycle` and joins `backendPieces` (`packages/app/src/app-state-piece.ts`). `AppState` does not call into a piece on a tab or engine event, and a piece imports only types from `app-state.ts`. No check enforces this one.
- **A keyboard shortcut:** a command registered with `app.commands` and bound with `app.keybindings.register`, so the user can rebind it; an editor that must finish its draft first asks `matchesCommandKey` (`packages/app/src/settings.ts`). No check enforces this one.
- **What a widget stores (a number, a choice, a file, text):** ask `widgetValueOf(spec)` (`packages/core/src/schema/widget-value.ts`), never the widget type. Its table is the one declaration for built-in types; a built-in kind without an entry fails `packages/widgets/test/widgets.test.ts`. A widget type with no entry, such as a pack's, stores `'none'`. How a row is shown or edited (for example `WidgetView.filePicker`) is a flag on the view registration that canvas reads through `WidgetMeasure`. `pnpm check:extension-literals` rejects any `widgetType` comparison and any `dinkster.<pack>.<node>` literal in host code.
- **A canvas measure from a widget registry:** `registryWidgetMeasure(registry, adjust?)` (`packages/canvas/src/layout.ts`), which gives every host and gallery the same default view, looks, and left-out unregistered kinds; a host that knows an editor's controls take a different height passes `adjust`. No check enforces this one.
- **A control:** see UI primitives and visual verification.
- **Runtime JSX layout and animation:** use `productGeometry` from `@dinkster/ui` for screen measurements, canvas projections (tokens times zoom), and animation progress, never colors or fixed design values. Host decoration uses design tokens in the shared stylesheet. `pnpm check:raw-controls` rejects JSX `style=` and `pnpm check:design-system` rejects literal geometry values.
- **Code two files need:** one shared module. `pnpm check:duplicate-code` rejects cross-file copies of 10 significant logical lines in production `packages/*/src`; only shrink exact-content exceptions.

## Package performance and architectural invariants

- For performance work, use the [performance index](docs/performance.md) to choose a regression check and update the relevant baseline or coverage gap with the fix.

Follow the scoped invariants in each package before modifying its core paths:
- [Node interfaces and elaboration (`@dinkster/core`)](packages/core/AGENTS.md)
- [Workflow worker pool, catalog startup, and overlays (`@dinkster/app`)](packages/app/AGENTS.md)
- [Canvas frame budget, tile reuse, and interactive drags (`@dinkster/canvas`)](packages/canvas/AGENTS.md)
- [Shared immutable fetches and batched reads (`@dinkster/client`)](packages/client/AGENTS.md)
- [Virtualized lists and batched DOM measurement (`@dinkster/ui`)](packages/ui/AGENTS.md)

## Engine HTTP requests

- Call declared routes through `callRoute` (`packages/client/src/http-endpoint.ts`) from the route's area client in `packages/client/src/routes/<area>.ts`. Engine areas are exposed as `DinksterConnection.api.<area>`; supervisor areas (the `SUPERVISOR_ROUTES` table) as `supervisorApi(baseUrl).<area>`. The table an area sits in fixes its transport, and the transport types keep an area on its own listener. Route names, methods, and paths come from `packages/client/src/http-routes.generated.ts`; regenerate it with `python <Dinkster>/tools/gen_http_routes.py --frontend-root .` whenever `DINKSTER_REF` moves, and implement every frontend-audience route it lists (typecheck enforces this).
- Hand-written engine request paths are banned (`pnpm check:engine-requests`). When a request does not fit a declared route or `callRoute`, declare or extend it in the engine first, then extend the client seam in the same pull request that uses it.

## UI primitives and visual verification

- Host controls use shared `Product*` primitives and design tokens (`pnpm check:raw-controls` and `pnpm check:design-system` must pass).
- Visually inspect every user-visible UI change in dark mode against a running browser stack and embed screenshots in the PR description.

## Local dev servers and E2E testing

- Ephemeral test servers on unused loopback ports are self-serve (`playwright.config.ts` sets `reuseExistingServer: false` and spawns fresh servers).
- Never kill, restart, or disturb a standing user-facing `:5199` frontend or `:3639` backend process while an active session is using it.
- Vite proxies `/api` to `DINKSTER_NATIVE_BACKEND` (default `http://127.0.0.1:3639`). Current schema wire version is `DINKSTER_SCHEMA_WIRE_VERSION = 2` (`packages/core/src/schema/dinkster-wire.ts`).
