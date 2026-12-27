# Design: several machines on one chat, and questions in the chat

## Context

Each machine runs its own bridge beside its own small core. The machines' cores link to one central core, which alone reads the chat. The bridge talks only to the core on its machine.

This change serves **finish line B: every bridge operation goes through the core.** Finish line A, agents reach outside systems only through the core, is not the bridge's part.

## Names used by all four specs

| Name | Meaning |
|---|---|
| central core | the one core that reads the chat |
| machine | one bridge, its core and its host; `instance` in the core's code, `<instance>:<session>` as a label |
| `place: "general"` | the command was typed in General, and its answer goes there |
| asked, answered | `local.opencode.question.asked` and `.answered`, `local.opencode.permission.asked` and `.answered` |
| `if_whole` | what may answer a prompt when the chat shows all of it |
| offered, withheld | a prompt that the chat may answer; one that it may not, with the reason |
| refused | a command, message or answer that was not carried out, with a reason for its sender |
| undeliverable | a reply or tap that reached no machine; found by the central core, shown by the chat plugin |
| offline | a linked machine that is not connected; the central core says so once |
| step | one field of a form, asked as a question of its own |

## Decisions

- **The bridge does not know the other machines.** The central core sends a command to all of them, or asks which one. The chat plugin puts the machine's name on what it shows. The bridge answers for itself.
- **The place travels with the command.** The bridge returns the place it was given instead of guessing it from the session. It is sent only to a core that accepts it, because an older core refuses an event with an unknown field.
- **One effect for one command id.** The central core may send a command again when one machine failed. The bridge already keeps the ids it applied, across restarts (`src/sbapplied.ts`); the tests prove it for commands without a session.
- **The core refuses a second bridge, the bridge only shows it.** Two bridges on one core would take each other's answers. Today every bridge of a user publishes under the same label, so the label becomes `oob-bridge:<id>`. It prevents a mistake; it is no protection against a program of the same user.
- **Steps are made in the bridge.** To the core each step is a normal question, so it needs no new event and keeps every check. The bridge stores the form's id, the step and the values so far in the store of open prompts (`src/sbopen.ts`).
- **Several choices are typed, not tapped.** A button answers at once, so it cannot collect several choices. `resolveAnswer` in `src/inbound.ts` already reads `1,3`.
- **All fields are checked before the first step.** Otherwise the operator answers two steps and learns at the third that the form cannot be finished.
- **`sb.unattended` only ever closes or rejects.** It never answers for the operator.

## Risks

- A core may close a question when its answer is refused. Then the bridge asks the step again under a new id; the test "A number outside the list" decides which is needed.
- The host may not let a plugin close a form. Then `sb.unattended` interrupts the turn with the reason instead; task 4.5 checks this first.
- An older core loses replies with the place field. The core is released first, the bridge last.

## Not here

The Mini App through the core. Until then it does not run on a machine that must not go around the core.
