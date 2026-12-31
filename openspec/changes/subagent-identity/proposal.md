## Why

In a chat with several subagents every message looks alike: each card starts with the same 🤖, and a question or permission names the agent in the middle of a sentence or, under `transport: "sb"`, not at all. Under `sb` there is no subagent card either.

## What Changes

- **A role icon for each agent**, from its name: builder 🔨, reviewer 🧐, security reviewer 👮, explorer and analyzer 🔎, investigator 🔬, writer 📝, general 🤖. Any other name gets one icon that depends on the name only. `cards.icons` overrides them by agent name or role. The status icon stays on its own line.
- **A number for a second subagent of the same agent** in a session: `🔎 explore #2`.
- **The same icon and name lead** the card, the questions, the permission requests and the permission notice of that subagent, on every transport.
- **The card says what the subagent does now** in one plain line (`Running a command`), never the command. Once it ended the line is its outcome: the last line it said, or the reason it failed.
- **Cards under `sb`**: one message per subagent, edited in place, while chat is on for the session.

## Capabilities

### New Capabilities

- `subagent-identity`: the icon and name of a subagent, and its card under `sb`.

## Out of scope

A reply to the card under `sb`, and a card there while chat is off: the core has no field for either. The contract it would need is in `design.md`. Numbers do not outlive a restart of the bridge.

## Impact

- **Existing surface audit.** `src/subcards.ts` (icons, plain tool lines), `src/bridge.ts` (card state, lead of prompts), `src/sb.ts` (lead of what it publishes), `src/server.ts` (one more host event), `src/config.ts` (`cards.icons`), `src/connectors/telegram-render.ts`, README.
