# Dinkster-Frontend guidance

## Documentation and style

- Keep docs concise and current: edit existing facts in place when behavior changes; keep plans, handoffs, and progress tracking in GitHub issues and PRs.
- Use plain 7-bit ASCII in code, comments, commits, PRs, and docs (locale resource files `en.json` and `zh.json` are the only locale catalogs; adding another locale requires a user ruling).
- Comments explain non-obvious invariants and constraints without temporary planning jargon or history narratives.
- `pnpm check:duplicate-code` (in `pnpm ci:fast`) rejects cross-file copies of 10 significant logical lines in production `packages/*/src`; import shared code instead, and only shrink exact-content exceptions.

## Package performance and architectural invariants

Follow the scoped invariants in each package before modifying its core paths:
- [Node interfaces and elaboration (`@dinkster/core`)](packages/core/AGENTS.md)
- [Workflow worker pool, catalog startup, and overlays (`@dinkster/app`)](packages/app/AGENTS.md)
- [Canvas frame budget, tile reuse, and interactive drags (`@dinkster/canvas`)](packages/canvas/AGENTS.md)
- [Shared immutable fetches and batched reads (`@dinkster/client`)](packages/client/AGENTS.md)
- [Virtualized lists and batched DOM measurement (`@dinkster/ui`)](packages/ui/AGENTS.md)

## Engine HTTP requests

- Call engine routes through `callRoute` (`packages/client/src/http-endpoint.ts`) from the route's area client in `packages/client/src/routes/<area>.ts`, exposed as `DinksterConnection.api.<area>`. Route names, methods, and paths come from `packages/client/src/http-routes.generated.ts`; regenerate it with `python <Dinkster>/tools/gen_http_routes.py --frontend-root .` whenever `DINKSTER_REF` moves, and implement every frontend-audience route it lists (typecheck enforces this).
- Hand-written engine paths only go down (`pnpm check:engine-requests`). When a request does not fit a declared route or `callRoute`, declare or extend it in the engine first, then extend the client seam in the same pull request that uses it.

## UI primitives and visual verification

- Host controls use shared `Product*` primitives and design tokens (`pnpm check:raw-controls` and `pnpm check:design-system` must pass).
- Visually inspect every user-visible UI change in dark mode against a running browser stack and embed screenshots in the PR description.

## Local dev servers and E2E testing

- Ephemeral test servers on unused loopback ports are self-serve (`playwright.config.ts` sets `reuseExistingServer: false` and spawns fresh servers).
- Never kill, restart, or disturb a standing user-facing `:5199` frontend or `:3639` backend process while an active session is using it.
- Vite proxies `/api` to `DINKSTER_NATIVE_BACKEND` (default `http://127.0.0.1:3639`). Current schema wire version is `DINKSTER_SCHEMA_WIRE_VERSION = 2` (`packages/core/src/schema/dinkster-wire.ts`).
