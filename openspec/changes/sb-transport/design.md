# Design: several machines on one chat

## Context

Each machine runs its own bridge beside its own small core. The machines' cores link to one central core, which alone reads the chat. The bridge talks only to the core on its machine.

## Decisions

- **The bridge does not know the other machines.** The central core sends a command to all of them, or asks which one. The chat plugin puts the machine's name on what it shows. The bridge answers for itself.
- **The place travels with the command.** The bridge returns the place it was given instead of guessing it from the session. It is sent only to a core that accepts it, because an older core refuses an event with an unknown field.
- **One effect for one command id.** The central core may send a command again when one machine failed. The bridge remembers the ids it carried out, so a retry is harmless.
- **The core refuses a second bridge, the bridge only shows it.** Two bridges on one core would take each other's answers.

## Risks

- A repeated id after a restart: the memory of ids must survive it, or the command must be safe to repeat. Task 2.5 tests both.
- An older core loses replies with the place field. The core is released first; the bridge last.

## Not here

Questions with several fields in the chat, and the Mini App with several machines.
