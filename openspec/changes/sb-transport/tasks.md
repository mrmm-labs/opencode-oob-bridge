## 1. The sb transport (one PR)

- [x] 1.1 `transport` is `direct` when absent, `sb` with absolute `sb.module` and `sb.socketDir`, and anything else is refused. Verify: `src/sb.test.ts`.
- [x] 1.2 Under `sb` no connector starts and the module is loaded; under `direct` nothing is loaded. Verify: `src/sb.test.ts`.
- [x] 1.3 A question or a permission is published once under its id; a session gets one reader. Verify: `src/sb.test.ts`.
- [x] 1.4 An answer is reported through `client.answered`, from a chat and from the TUI, and a repeat is dropped. Verify: `src/sb.test.ts`.
- [x] 1.5 Commands run against the host; a permission answer follows `permissions.remote`. Verify: `src/sb.test.ts`.
- [x] 1.6 `/oob status` and the sidebar show the transport's lines. Verify: `src/sb.test.ts`.

## 2. Several machines

Order: each code task follows its failing test. Nothing here starts before the owner's go. The core side is specified in the core's repository and is released first.

- [ ] 2.1 Write the failing check that every handler of an event from the core ends in an effect or a reason; list the handlers it finds today. Verify: `src/sb-refusal.test.ts`.
- [ ] 2.2 Give each handler found in 2.1 its reason. Verify: `src/sb-refusal.test.ts`.
- [ ] 2.3 Write the failing tests for the place of an answer, with a core that knows the place and one that does not. Verify: `src/sb-commands.test.ts`.
- [ ] 2.4 Send the place with every reply, menu steps and follow-ups included (written in #259; prove it here). Verify: `src/sb-commands.test.ts`.
- [ ] 2.5 Write the failing tests with two bridges: own sessions only, `resume`, `digest` and `night` answered or refused with a reason, a repeated id carried out once. Verify: `src/sb-machines.test.ts`.
- [ ] 2.6 Make 2.5 pass. Verify: `src/sb-machines.test.ts`.
- [ ] 2.7 Write the failing tests for a refused second bridge and for a reconnect after a restart. Verify: `src/sb-machines.test.ts`.
- [ ] 2.8 Show the core's refusal in the status. Verify: `src/sb-machines.test.ts`.
- [ ] 2.9 Run the two-machine test of the core's repository with this bridge, then a real chat with two machines.
