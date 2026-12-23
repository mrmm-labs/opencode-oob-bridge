## 1. The sb transport (one PR)

- [x] 1.1 `transport` is `direct` when absent, `sb` with absolute `sb.module` and `sb.socketDir`, and anything else is refused. Verify: `src/sb.test.ts`.
- [x] 1.2 Under `sb` no connector starts and the module is loaded; under `direct` nothing is loaded. Verify: `src/sb.test.ts`.
- [x] 1.3 A question or a permission is published once under its id; a session gets one reader. Verify: `src/sb.test.ts`.
- [x] 1.4 An answer is reported through `client.answered`, from a chat and from the TUI, and a repeat is dropped. Verify: `src/sb.test.ts`.
- [x] 1.5 Commands run against the host; a permission answer follows `permissions.remote`. Verify: `src/sb.test.ts`.
- [x] 1.6 `/oob status` and the sidebar show the transport's lines. Verify: `src/sb.test.ts`.
