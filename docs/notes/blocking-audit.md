# Blocking-steps audit (partial, parked)

Status: unfinished. Read from source only; nothing was timed, so there are no worst-case numbers yet.

## Goal

The bridge never delays session start, the input box or a prompt.

## Found so far

The server entry (`src/index.ts`) is a no-op. All work is in the TUI plugin setup, `setup()` in `src/tui.ts`.

Awaited before `setup()` returns:

- `src/tui.ts:164`: `await loadConfig()`, a config file read and parse.
- `src/tui.ts:182`: `await settings.load()`, a settings file read.
- `src/tui.ts:204`: `await store.load()`, a read of `pending.jsonl`, which grows with the file.

Not blocking: the keymap layer is registered before any await (`src/tui.ts:148`), the sidebar loads fire-and-forget (`src/tui.ts:171`), and event handlers are `void`-called (`src/tui.ts:228`).

Awaited only when called: `host.agents` and `host.models` wait on a sync (`src/tui.ts:103`, `src/tui.ts:113`); `host.session` waits on `client.session.get` (`src/tui.ts:48`).

## Not done

- Connector `create` and start (Telegram calls, topics file load) after `src/tui.ts:183`: not read.
- The messages "bridge runs in another OpenCode process" and "bridge is starting": not found in repo `src` (grep), so they may come from the installed 0.53.2 or from the host. Leader election and any file lock were not located.
- The health-check restarts of a busy server: not examined.
- Timings: none.
- Fixes, tests, redesign options: not started.
