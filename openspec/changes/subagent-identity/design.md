## Decisions

- **The icon comes from the name, not from state.** A known role is matched on a word of the agent's name; any other name is hashed (FNV-1a) over a fixed list. The list's order and length are part of the behaviour: changing them gives known agents another icon.
- **One code point, no status mark.** An icon of the config must be one emoji and none of the status icons, so a role is never read as a status.
- **What it does now comes from `session.tool.input.started`,** the only tool event that names the tool. Its input is never read, so the line cannot leak a command. It is masked as every other line.
- **Under `sb` the card is a turn that never ends.** The core edits the message of a turn while its texts come with `final: false`. The card is published as `turn.text` of the root session with the turn `sub_<session id>`, always with `final: false`. A `final: true` would make the core forget the message and post the next change anew.
- **Chat off means no card under `sb`.** The core drops the text of a turn then and forgets its messages, so the bridge does not send it and posts a new card once chat is on again.
- **Waiting under `sb` is read from the host's events,** because the open prompts are kept by the `sb` half and not in the bridge's own store.
- **A permission's lead goes into `action`.** It is the only text the core shows first. A lead that would not fit the limit is left out rather than the request cut.

## Limits under `sb`

- The core keeps the messages of a turn in memory: after a restart of the core the next change posts a new card.
- The channel must be able to edit; otherwise each change of the card is a new message.

## What the core and the chat plugin would need

A reply to the card, and a card while chat is off, need this contract:

1. A new event `local.opencode.session.card`: `{ session, card, text, closed? }`. `card` is a stable id (up to 64 characters). The core keeps one message for each `session` + `card`, edits it silently in place, sends it whether chat is on or off, and keeps its message reference over a restart. `closed: true` makes the last edit and forgets the reference.
2. An optional `card` on `question.asked`, `permission.asked` and `session.notice`: the id of the card the message is about.
3. An outbound `reply_to` on the core's channel message, filled from the message reference of that card; left out when there is none. The chat plugin passes it to the chat's own reply field and still sends the message when the card was deleted.
4. The optional `agent` that `question.asked` and `permission.asked` already carry shown by the core in front of the text. The bridge then stops writing the lead into `title` and `action`.
