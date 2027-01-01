## Context

- The status card's rows are built in `card()` and the turn card's row in `turnCard()`, both in `src/connectors/telegram.ts`. Taps come back as `ctl:<control>` or `chatoff`. The app's rows are in `session()` in `miniapp/views.js`. The command list is `ALL` in `src/commandmenu.ts`.
- The "Done" card and the turn card are one card: its first line says done or failed. It is one surface here.
- The config file is read once at start, and an error in it stops the whole plugin. Nothing in the repository reloads it.
- The status card is edited only when its text changes, so a change of buttons alone would not show today.
- Only Interrupt checks who tapped. The other buttons accept any member of the paired chat.

## Example

```jsonc
{
  "version": 1,
  "actions": {
    "tests": {
      "type": "prompt",
      "label": "Run tests",
      "icon": "🧪",
      "text": "Run the tests of what you changed and report the failures.",
    },
    "review": {
      "type": "prompt",
      "label": "Review",
      "when": ["idle"],
      "ask": {
        "question": "Review what?",
        "choices": [
          { "label": "Last change", "value": "Review your last change." },
          { "label": "Whole branch", "value": "Review the whole branch." },
        ],
      },
    },
    "board": {
      "type": "open",
      "label": "Board",
      "url": "https://example.com/board",
    },
  },
  "surfaces": {
    "status_card": {
      "fields": ["title", "agent", "time"],
      "rows": [["interrupt"], ["qa", "tests", "review"], ["board", "open_app"]],
    },
  },
}
```

The other surfaces keep their defaults. Stop chat was left out of the rows, so it is added as the last row.

## The format

| Key                     | Value                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `version`               | `1`. Any other value refuses the file.                                                                        |
| `actions.<id>`          | An action. The id matches `[a-z][a-z0-9_]{0,23}`. An id of a default action replaces that action. At most 40. |
| `tap`                   | Who can tap: `default` and `actions`, see "Who can tap"                                                       |
| `surfaces.status_card`  | `rows` and `fields`, each optional                                                                            |
| `surfaces.turn_card`    | `rows`                                                                                                        |
| `surfaces.app_session`  | `rows`. The first row is always visible, the others are under Controls.                                       |
| `surfaces.command_list` | `items`: an ordered list of command names and action ids, at most 40                                          |

`rows` is a list of at most 6 rows of 1 to 5 action ids. A surface or key that is left out keeps its default.

Every action has `type` and `label` (1 to 24 characters), and may have `icon` (one emoji), `when` and `confirm`.

`when` is a list of conditions that must all hold: `chat` (chat is on), `busy`, `idle`, `stuck` (suspended, or working without progress). It decides whether the button is shown, and is checked again at the tap. `busy` with `idle` is refused.

| Type      | Options                                                                | What it does                                                                                                         |
| --------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `prompt`  | `text` (1 to 2000 characters) or `ask`; `delivery`: `steer` or `queue` | Sends the text as a typed message. Without `delivery` it is delivered as a plain message from that surface is today. |
| `command` | `command`, and `args` (one line, 200 characters) or `ask`              | Runs a listed command                                                                                                |
| `open`    | `to: "app"`, or `url` (https, no user or password in it)               | Opens the session in the app, or a link                                                                              |
| `control` | `control`: `interrupt`, `stop`, `diff`, `stop_chat`                    | A built-in control                                                                                                   |

`ask` is `{ question, choices: [{ label, value }] }` with 2 to 8 choices. The chosen `value` becomes the whole `text` or `args`, so nothing is substituted into a string. `ask` with `text` or `args`, and `ask` or `confirm` on `open`, are refused, and so are `ask` and `confirm` together: the choice is the answer.

The commands are `status`, `model`, `agent`, `variant`, `compact`, `undo`, `resume`, `qa`, `update`, `afk`, `back`, `auto` and `digest`. `agent` takes neither `args` nor `ask`: it always shows its list, because an agent can have looser permissions than the current one.

Where a type can go:

|           | status_card, turn_card                         | app_session                                 | command_list        |
| --------- | ---------------------------------------------- | ------------------------------------------- | ------------------- |
| `prompt`  | yes                                            | yes                                         | yes                 |
| `command` | yes                                            | `qa`, `update`, `compact`, `undo`, `resume` | yes                 |
| `open`    | yes                                            | `url` only                                  | no                  |
| `control` | all four (`stop_chat` on the status card only) | `stop`                                      | `interrupt`, `stop` |

The limits leave out cases that would need new code, such as a model menu drawn in the app beside the picker it already has.

### The defaults, in the same format

| Id                | Type                 | When           | Notes                        |
| ----------------- | -------------------- | -------------- | ---------------------------- |
| `interrupt`       | control `interrupt`  | `chat`, `busy` | asks first, always           |
| `qa`, `update`    | command of that name | `chat`         |                              |
| `stop_chat`       | control `stop_chat`  | `chat`         |                              |
| `open_app`        | open `app`           |                | shown when the app is set up |
| `diff`            | control `diff`       |                |                              |
| `continue`        | prompt `continue`    |                |                              |
| `stop`            | control `stop`       |                |                              |
| `compact`, `undo` | command of that name |                | `undo` asks first, always    |
| `app_stop`        | control `stop`       | `busy`         | `confirm`                    |
| `app_resume`      | command `resume`     | `stuck`        | `confirm`                    |

| Surface              | Default                                                           |
| -------------------- | ----------------------------------------------------------------- |
| `status_card.rows`   | `[interrupt]`, `[qa, update]`, `[stop_chat]`, `[open_app]`        |
| `status_card.fields` | `title`, `agent`, `project`, `session`, `stuck`, `watch`, `time`  |
| `turn_card.rows`     | `[diff, continue, qa, update, stop]`                              |
| `app_session.rows`   | `[qa, update, app_stop, app_resume]`, `[undo, compact, continue]` |
| `command_list.items` | the list in `src/commandmenu.ts`, unchanged                       |

Labels and icons are today's (the app button reads "📱 Open"). The danger and primary colours in the app follow from the action (stop, resume) and are not an option.

## Decisions

- **Its own file, not a key of the config file.** It can be reloaded alone, an error in it cannot stop the bridge, and another program can read it without reading the bridge's tokens and paths. This is decision 1 below.
- **No shell command type.** The file is reloaded while the bridge runs, and an agent with file access can write it. With a shell type, an edited file plus one tap would run a program on the machine outside OpenCode's permission rules. A prompt reaches the same result through the session, where those rules apply. So a button can do no more than a message typed in the chat.
- **What a button can never do.** There is no type or command that answers a question, decides a permission or an approval, or turns chat on. The internal `pick` and `reply` commands, and `chat`, are not in the command list. A prompt button sends a new message and never fills an open form.
- **One resolver.** `resolve(settings, surface, state)` returns rows of `{ id, fingerprint, label, icon, confirm, ask }`. Telegram and the app draw that and decide nothing themselves. `{ id, fingerprint, choice }` comes back, and one function checks it and runs it through the existing command, control or `Actions` path, with its `chat.deny` and chat checks.
- **Chat cards need chat on to send.** On a chat card a `prompt`, `qa` or `update` is shown and run only while chat is on, whatever `when` says, as today. In the app a prompt follows the rule of the app's own message box.
- **Stable ids and a fingerprint.** Callback data is `b:<id>:<fingerprint>`, at most 39 bytes of the 64 allowed. The fingerprint is the first 12 hex digits of the SHA-256 of the action's `type`, options, `ask` and `confirm`, as JSON with sorted keys and defaults filled in. Label, icon and `when` are left out: renaming a button does not break old cards.
- **A stale tap** (unknown id or other fingerprint) runs nothing. The toast says "This button is from older settings. Nothing was sent." The status card is redrawn; a turn card loses its buttons.
- **Buttons posted before this release** keep their `ctl:` and `chatoff` data and their fixed handlers. What they do never follows the settings, so they do what the card says. Who can tap them does: see "Who can tap".
- **Asking** uses the existing menu of the connector: it expires after 10 minutes, and its tap is checked against the choices offered. The menu keeps the fingerprint, and the action is checked again at the pick, so a change in between refuses it. In the app the existing confirm dialog is used, with the choices as buttons; the bridge refuses an action that needs a confirmation or a choice and came without it. `interrupt` and `undo` keep their own question and are not asked twice.
- **Stop chat.** The id `stop_chat` can get another label and icon, nothing else. If no row of the status card holds it, the resolver adds it as the last row. Its callback data stays `chatoff`, which does not pass through the settings, and `/chat off` works as before.
- **Card lines.** The first line is what the pinned bar shows, so it is not a field. `fields` picks from the seven lines that exist. Every line already leaves itself out when it has nothing to say, so no case was found that needs a template.
- **Command names.** An action in `command_list` is registered under its id, with its label as the description, and `/help` names it. Typing it follows who can type commands, not `tap`, except for a stop (see _Who can tap_). An id that is also a command or an alias must run that same command or control; otherwise the file is refused, also when the action is not in the list. Such a name in the list is the command itself. A built-in command left out of the list still works when typed. A command whose feature is off is skipped, as today.
- **Reload.** The bridge reads the file every 10 seconds and compares the content. A file watcher is not used: many editors replace the file, which ends a watch. A file that is missing in one read counts as removed only if the next read misses it too. Status cards of sessions with chat on are then redrawn within the existing edit limits; others at their next change or `/status`. The comparison that skips an unchanged card covers its buttons as well as its text.
- **Errors.** The parser reports the first error as a path and a rule, for example `surfaces.status_card.rows[1][0]: no action "test"`. It never repeats prompt text, arguments or links. The last good content is kept in the data directory, so a restart with a broken file also keeps it; it is checked again when read, and the defaults are used if it is refused. The chat gets one message per broken content, and one line when a change was applied. That line also shows an edit the owner did not make. The message goes to General or the private chat; where the bridge has no such place, `/oob` status and the log show it.

## Who can tap

```jsonc
"tap": { "default": "owner", "actions": { "qa": "group", "update": "group" } }
```

- `owner` is the paired owner. `group` is every member of the paired chat. `"default": "group"` also opens `stop`, which stops the running turn, as Interrupt does; to keep that for the owner, set `stop` to `owner` in `actions`. `default` covers every button; `actions` overrides it for one id. Without `tap`, every button is `owner`.
- **Never wider than today.** The control `interrupt` and the command `agent` (an agent can have looser permissions) stay `owner` whatever the file says. Permissions, questions and approvals are not buttons of this file, so no setting reaches them.
- **An unknown value means owner.** This is the one value that does not refuse the file: refusing would keep the last good settings, which may be wider. The file applies, that entry counts as `owner`, and the chat says so. The same holds for `group` on a locked action. An unknown key, or an id that is not declared, still refuses the file.
- The rule is read at the tap. It is also part of the fingerprint, so a card drawn by the message core with an older rule is refused.
- **Decided on 2027-01-01: a typed stop follows the Stop button.** `/stop` was open to every member while its button was for the owner, so the rule of the button protected nothing. A typed `/stop` now follows the `tap` of `stop`, and an added command with the control `stop` follows its own; without `tap` that is the owner. The check is in the connector, the only place that knows who typed. The other typed commands stay as they were.
- A menu opened by an `owner` button takes its pick from the owner only.
- **A group paired without a known owner.** Nobody counts as owner there. `owner` buttons are refused for everybody, with a toast that says to pair again. Buttons set to `group` work. `/chat off` can always be typed.
- Buttons posted before the upgrade follow the rule of the action with their name, for example `qa`.

## For another program that draws cards

`docs/buttons/` holds `schema.json`, this table of rules in words, and example files, valid and invalid, each with the expected result. The bridge's own tests run on them. Another program reads the same file, draws `rows` with what its platform has, and may drop `icon`. Telegram's limits (64 bytes, one emoji size, edit rate) are only in the Telegram connector.

## Cards drawn by the message core

With `transport: "sb"` the message core draws the cards. The change is finished only when those cards follow the file too: the bridge's pull requests may merge earlier, but the change is archived and announced only after the last part.

The smallest contract found: **the bridge resolves, the core draws.** The core never reads the file, and no second program has to agree on defaults, conditions or fingerprints.

| Step               | What is sent                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| The core can do it | `button_rows` in the features of `chat.state`. Without it the bridge sends the fixed `commands` it sends today.        |
| Status card        | `rows` in `session.status`. The lines are already in its `text`, so `fields` needs nothing new.                        |
| Turn card          | `rows` in `turn.card`, instead of `commands`                                                                           |
| A button           | `{ "label", "action": "<id>:<fingerprint>", "tap"? }`, or `{ "label", "url" }`, or `{ "label", "app": true }`          |
| A tap              | the existing `command.in` with `name: "button"`, `args: ["<id>:<fingerprint>"]`, `card: true`. Nothing new comes back. |

What the core does with rows, which it treats as untrusted input:

- At most 6 rows of 5 buttons, labels of 1 to 32 characters drawn as plain text, `action` matching `[a-z][a-z0-9_]{0,23}:[0-9a-f]{12}`, `url` only `https` without credentials, each action once. If one rule fails, all rows are dropped and the card is sent without buttons; the message is never lost.
- It keeps the actions and their `tap` with the message it sent. A tap on an action that is not kept for that message is refused.
- It checks `tap` where it authenticates the person. Anything but `group` means owner. It knows no action by meaning; the bridge never sends `group` for a locked one.

The bridge then checks the fingerprint, the conditions and `chat.deny` as for its own cards, and sends the status again when the button was from older settings.

Not chosen: the core reading the file (two parsers, and the core may run on another machine), and sending the action itself with the button (prompt texts would leave the bridge, and a tap could carry one back).

## Risks

- **An owner that is not known.** See "Who can tap": only buttons set to `group` work there until the group is paired again.
- **`group` lets any member send the session a message.** The same members can already type one. The README says so next to the setting.
- **An agent edits the file.** It can only build buttons that do what a typed message does, and the chat says that the settings changed.
- **An upgrade adds a command with the name of an action.** The file is refused with that reason and the defaults are used until the action is renamed.

## Decisions of the operator

1. The settings live in their own small file, applied without a restart.
2. Only the owner can tap by default. The file can change this for all buttons and per action.
3. Cards drawn by the message core follow the settings in this change, not later.

## Size

About 1,700 lines in 4 pull requests of this repository (about 800, 350, 350, 200), and about 250 and 300 lines in the message core and in its chat plugin. Estimates from the files listed in the tasks, not measurements.
