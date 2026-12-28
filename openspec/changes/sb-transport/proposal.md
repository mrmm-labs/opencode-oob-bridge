## Why

A message core outside the bridge is to own the channels, the routing and the away state. The bridge keeps what only it can do: the host calls, the TUI and the sidebar. It needs a mode in which it reports to that core instead of running its own channels.

## What Changes

- **`transport: "direct" | "sb"`** (default `direct`). `sb` needs `sb.module` and `sb.socketDir`, both absolute. Any other value, or a missing key, stops the start; it never falls back.
- **Under `sb` no connector and no approval service starts.** The core's plugins own the channels.
- **Questions and permissions are published** as asked events under the form or request id. An answer is reported as answered, from a chat through the executor's `onAnswered` and from the TUI through the form or permission reply event.
- **Commands from the core run against the host the bridge already has**: message, steer, qa, update, stop, resume, compact, rename, agent, model, undo. A permission answer follows `permissions.remote`.
- **`/oob status` and the sidebar show the transport's lines.**
- **Several machines on one chat.** An answer goes where its command was typed; a command without a session is answered for this machine only; what the bridge cannot do is said with a reason; a second bridge on one core is refused by the core and the status says so.
- **Questions with several fields or choices are answered in the chat**, one field after the other. `sb.unattended` is for a machine with no terminal to answer at.
- **Finish line B:** every bridge operation goes through the core. A check in CI keeps it so.

## Capabilities

### Modified Capabilities

- `server-bridge`: the transport.
- `pilot-tui`: the status lines.

## Impact

`src/sb.ts` (new), `src/config.ts`, `src/server.ts`, `src/control.ts`, `src/sidebar.ts`, `src/menu.ts`, `README.md`, `oob-bridge.example.jsonc`. The core's bridge module is loaded from the configured path, so this repository has no dependency on it.

Not in this change: turn text and cards, session state, files from a chat, a reader for a session that is quiet since the start. Each is its own change.
