## 1. Panel and command

- [x] 1.1 Failing tests with fake station programs and a second, plain channel. Verify: `node --test src/station.test.ts`.
- [x] 1.2 Build the panel. Verify: the same tests pass.
- [x] 1.3 Failing tests of `/station` in Telegram: owner only, edit in place, forwarded ignored. Verify: `node --test src/connectors/telegram-station.test.ts`.
- [x] 1.4 Config, menu, session counts, README. Verify: `pnpm test && pnpm run typecheck && pnpm run lint`.
