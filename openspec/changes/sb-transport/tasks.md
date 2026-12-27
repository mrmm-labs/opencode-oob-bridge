## 1. The sb transport (one PR)

- [x] 1.1 `transport` is `direct` when absent, `sb` with absolute `sb.module` and `sb.socketDir`, and anything else is refused. Verify: `src/sb.test.ts`.
- [x] 1.2 Under `sb` no connector starts and the module is loaded; under `direct` nothing is loaded. Verify: `src/sb.test.ts`.
- [x] 1.3 A question or a permission is published once under its id; a session gets one reader. Verify: `src/sb.test.ts`.
- [x] 1.4 An answer is reported through `client.answered`, from a chat and from the TUI, and a repeat is dropped. Verify: `src/sb.test.ts`.
- [x] 1.5 Commands run against the host; a permission answer follows `permissions.remote`. Verify: `src/sb.test.ts`.
- [x] 1.6 `/oob status` and the sidebar show the transport's lines. Verify: `src/sb.test.ts`.

## 2. Checks and failing tests first

Finish line B: every bridge operation goes through the core. Each code task follows its failing test. The core side is specified in the core's repository and is released first. "Trip" marks what is needed first.

- [x] 2.1 (trip) Write the failing check that every handler of an event from the core ends in an effect or a reason; list the handlers it finds today. Verify: `src/sb-refusal.test.ts`.
- [ ] 2.2 (trip) Write the check that a direct feature has a row in the parity table, and the one that no chat service is called under `sb`. Verify: `src/sb-parity.test.ts`.
- [ ] 2.3 (trip) Write the failing full-path tests in the core's repository, with real bridge, core and chat plugin: session and message, reply, stop, status, question with one choice, typed text, several fields, several choices, permission once and reject, offline notice, two machines. Verify: the core's end-to-end job.
- [ ] 2.4 (trip) Start the real host program with a stand-in model in those tests instead of the stand-in host. Verify: the core's end-to-end job.
- [ ] 2.5 (trip) Write the failing tests for the check of the runs, then add the columns to the parity table, `pnpm run verify` and the CI step. Verify: `src/ci/verify.test.ts`, and one pull request that fails without its run.

## 3. Several machines

- [x] 3.1 (trip) Give each handler found in 2.1 its reason. Verify: `src/sb-refusal.test.ts`.
- [x] 3.2 (trip) Write the failing tests for the place of an answer, with a core that knows the place and one that does not. Verify: `src/sb-commands.test.ts`.
- [x] 3.3 (trip) Send the place with every reply, menu steps and follow-ups included (written in #259; prove it here). Verify: `src/sb-commands.test.ts`.
- [ ] 3.4 Write the failing tests with two bridges: own sessions only, `resume`, `digest` and `night` answered or refused with a reason, a repeated id carried out once. Verify: `src/sb-machines.test.ts`.
- [ ] 3.5 Make 3.4 pass. Verify: `src/sb-machines.test.ts`.
- [ ] 3.6 Write the failing tests for a refused second bridge and for a reconnect after a restart. Verify: `src/sb-machines.test.ts`.
- [ ] 3.7 Show the core's refusal in the status. Verify: `src/sb-machines.test.ts`.
- [x] 3.8 (trip) Write the failing test for the daily digest under `sb`, then send it through the core. Verify: `src/sb-parity.test.ts`.
- [x] 3.9 (trip) Write the failing tests for a failed turn under `sb`, with and without quiet hours, then tell it. Verify: `src/sb-parity.test.ts`.
- [x] 3.10 (trip) Write the failing test for a permission while `permissions.remote` is off, then tell it without a button. Verify: `src/sb.test.ts`.

## 4. Questions in the chat

- [x] 4.1 (trip) Write the failing tests for several fields, an answer at the terminal in between, a restart in between, a late answer and a field that cannot be shown. Verify: `src/sb-forms.test.ts`.
- [x] 4.2 (trip) Ask the fields one after the other and answer the host once. Verify: `src/sb-forms.test.ts`.
- [x] 4.3 (trip) Write the failing tests for several choices, with a property test over option lists and typed numbers: what reaches the host is always among the options shown. Verify: `src/sb-forms.test.ts`.
- [x] 4.4 (trip) Take numbers for several choices. Verify: `src/sb-forms.test.ts`.
- [ ] 4.5 (trip) Write the failing tests for `sb.unattended`, then add it. Check first that the host lets a plugin close a form. Verify: `src/sb-forms.test.ts`.

## 5. Proof

- [ ] 5.1 The full-path tests of 2.3 pass with this bridge.
- [ ] 5.2 A run on a real chat with two machines, after the owner's word.
- [ ] 5.3 One maintainer session asks its own questions through the core for one working day, before the owner's chat moves; what breaks is fixed and run again.
