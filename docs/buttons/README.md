# Button settings, version 1

The file `oob-buttons.jsonc` says which buttons a session's two cards have and which lines the pinned card shows. This folder is for a program that reads the same file:

- `schema.json`: the shape of the file.
- `examples/`: files that are accepted (`valid-*`) and refused (`invalid-*`). The first line of a refused one names the place the error must point at. The bridge's own tests run all of them.

How to use the file is in the [README](../../README.md#buttons-on-the-cards).

## Rules the schema cannot say

- A surface or key that is left out keeps its default. An action with the id of a default action replaces it.
- An id in `rows` or in `tap.actions` must be a default action or one of the file. An id is on a card at most once.
- `stop_chat` can change only its label and icon, is the only action with the control `stop_chat`, and goes only on the status card. When `status_card.rows` leaves it out it is added as the last row, so 6 rows without it are refused.
- `agent` takes no `args` and no `ask`.
- `ask` stands in place of `text` or `args`: the value picked is the whole text or argument. A value for `args` is one line of at most 200 characters. `confirm: true` with `ask` is refused.
- `confirm` changes nothing on `interrupt` and `undo`, which always ask, and is refused on `stop_chat`.
- An id that is a command or another name of one (`start`, `effort`, `pick`, `reply`) must run that command.
- `command_list.items` holds commands of the bot and ids of actions, each once. A link, `diff`, `stop_chat` and an action with the control `interrupt` under another id cannot be in it: only the owner can type `/interrupt`, and it has no second name. A name that is both is the command of the bot.
- `tap` of `stop` also says who can type `/stop`, and `tap` of an added command with the control `stop` who can type that command. Without `tap` it is the owner.
- `tap.default: group` also opens `stop`.
- A link that the channel refuses is left out of the cards until the file changes; the other buttons stay.
- `url` holds no user or password.
- `tap`: the control `interrupt` and the command `agent` are always `owner`. `group` on one of them, and any value that is not `owner` or `group`, count as `owner`, with a warning. This is the only wrong value that does not refuse the file.
- `prompt`, `qa` and `update` are shown on a card, and run from it, only while chat is on.
- A button is refused when its type, options, `ask`, `confirm` or `tap` changed since the card was drawn.

`icon` is optional to draw. `app_session` is reserved and refused for now.
