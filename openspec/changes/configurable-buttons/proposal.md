## Why

Every button the bridge shows is written in code: the status card, the turn card, the slash command list and the session screen of the Mini App each have their own fixed row. Changing a label, leaving one out, or adding "run the tests" needs a release. The lines of the pinned card are fixed too.

## What Changes

- **A button file**, `oob-buttons.jsonc`, next to the config file. It has a schema version, declares each action once, and places actions on four surfaces: status card, turn card (the "Done" card), slash command list, Mini App session screen. An unknown key or value refuses the file with an error that names the place.
- **Four action types, and no others**: send a prompt, run a listed command, open a link or the app, run a built-in control. An action may ask for a choice from fixed options, or for a confirmation, before it runs. There is no shell command type.
- **The pinned card's lines**: which ones and in which order, from a fixed list. The first line (watch, chat, state) always stays. No template language.
- **Today's buttons are the defaults.** With no file, every surface shows the buttons and lines it shows now.
- **Safe taps.** A button names its action by id and by a fingerprint of what the action does. After a settings change, a tap on an old card runs the same action as before or is refused with the reason, never another one.
- **Who can tap is a setting.** By default only the paired owner can tap a card button. The file can open all buttons, or single ones, to the members of the paired group. Interrupt and the agent menu stay with the owner. Today only Interrupt checks who taps, so the default is the one change that applies without a file.
- **Cards drawn by the message core follow the same file.** The bridge sends the finished rows with the card; the core draws them, checks who taps, and sends back the id of the button. The change is finished only when both kinds of card follow the file.
- **Stop chat always stays** on the status card while chat is on.
- **Reload without a restart.** A saved change is picked up within about 10 seconds. A broken file changes nothing: the last good settings stay, and the chat says what is wrong.
- **A format other programs can use.** The schema has no Telegram terms, and is published with example files.

Not in this change: an editor for the file in the app or the TUI, settings per project or per session, buttons on questions, permissions, approvals and alerts, the station panel, and the Mini App's own form controls (watch, chat, model, agent).

## Capabilities

### New Capabilities

- `buttons`: the file, the actions, the surfaces, the tap rules and the reload.

### Modified Capabilities

- `pinned-card`: the lines and the buttons come from the settings.
- `turn-card`: the buttons come from the settings.
- `command-menu`: the list can be reordered, shortened and extended.
- `mini-app`: the action rows of the session screen come from the settings.

## Impact

`src/buttons.ts` (new: defaults, parser, resolver), `src/server.ts` (the reload), `src/bridge.ts`, `src/commands.ts`, `src/commandmenu.ts`, `src/connectors/telegram.ts`, `src/connectors/telegram-render.ts`, `src/sb.ts`, `src/sbchat.ts`, `src/core/actions.ts`, `src/core/views.ts`, `miniapp/views.js`, `miniapp/controller.js`, `docs/buttons/` (new: schema and examples), `README.md`. No new dependency, no new route. The message core and its chat plugin each need a change of their own, listed in the tasks.

The open change `qa-command` modifies the same turn card requirement; it must be archived before this one.
