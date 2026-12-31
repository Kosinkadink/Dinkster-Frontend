# Headless collaboration demo

This example directory holds a Node 26.15.1+ participant for shared Dinkster
workflow sessions. It is a pnpm workspace package (`@dinkster/headless-demo`)
that uses `@dinkster/core` and `@dinkster/client` from this checkout, so the
workspace typecheck fails when those packages change under it. It can join a
named session, discover the first session in the app's `shared` scope, or
create a session from a minimal empty document.

After joining, it copies two nodes and their link when the workflow contains a
usable node-to-node link. Otherwise, it copies one node. The client marks the
first copy and moves it in four steps so a browser participant can watch the
update.

Use Node 26.15.1 or newer within 26.x and pnpm 11.28.8, matching the repository
toolchain. The client uses Node's built-in `fetch` and `WebSocket` implementations.

## Run against a local stack

Follow [Run from source](../../../README.md#run-from-source), including the
frozen install. Share a disposable workflow containing a node from the browser.
The demo edits the session. From the frontend root, replace `SESSION_ID` with
its ID and adjust the engine origin if you changed the default port:

```sh
pnpm --filter @dinkster/headless-demo start -- \
  --base-url http://127.0.0.1:3639 \
  --session SESSION_ID
```

The client joins the selected session, performs the
edits with short pauses, waits for acknowledgements, and leaves. Leaving does
not end the server session.

## Flags

- `--base-url URL` is required and names the Dinkster backend.
- `--token TOKEN` supplies an agent delegation when required. Prefer setting
  `DINKSTER_AGENT_TOKEN` privately to keep it out of shell history.
- `--session ID` joins a specific session.
- `--list` joins the first session in the `shared` scope.
- `--create` creates and joins a session containing an empty workflow.
- `--actor-id ID` selects the participant id. The default is `headless-demo`.
- `--owner NAME` identifies the person running the agent. The default is the
  operating system username.
- `--type TYPE` supplies a node type when the workflow is empty. It is normally
  needed with `--create`.
- `--end-session` ends a session created by this invocation after the demo.
  It is only valid with `--create`. Without it, the created session remains
  available.

Exactly one of `--session`, `--list`, or `--create` is required.

While connected, the client announces itself every two seconds as the
`headless-demo` agent using the `cli` harness so browser participants can
identify it.

## Local checks

`pnpm typecheck` at the repository root type-checks this package with the rest
of the workspace.
