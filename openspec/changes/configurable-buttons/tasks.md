Each test is written first and seen to fail.

## 1. The file and the two cards (PR 1, about 800 lines)

- [ ] 1.1 The defaults in the new format, and the resolver: with no file, both cards have the labels, rows and conditions of today. Verify: `src/buttons.test.ts`, and the button checks of `src/turncard.test.ts` and `src/connectors/telegram-pin.test.ts` with only the callback data changed.
- [ ] 1.2 The parser: every rule of the format, one error with its path, no content in the message; random input never throws and never gives an action outside the four types. Verify: `src/buttons.test.ts`.
- [ ] 1.3 `docs/buttons/`: schema, rules, valid and invalid examples. Verify: `src/buttons.test.ts` runs every example.
- [ ] 1.4 Taps by id and fingerprint; a stale tap is refused and the card redrawn; old `ctl:` and `chatoff` buttons do what they did. Verify: `src/card-tap.test.ts`.
- [ ] 1.5 Who can tap: owner by default, `tap.default` and `tap.actions`, the two locked actions, an unknown value, an owner that is not known, old buttons, and menus of an owner button. Verify: `src/card-tap.test.ts`, `src/buttons.test.ts`.
- [ ] 1.6 Stop chat is added when it is left out, and cannot be redefined. Verify: `src/buttons.test.ts`.
- [ ] 1.7 The pinned card's fields, also in the text sent to a message core. Verify: `src/connectors/telegram-render.test.ts`, `src/sb-cards.test.ts`.
- [ ] 1.8 Reload, last good copy, one message per broken content, redraw when only the buttons changed. Verify: `src/server.test.ts`, `src/connectors/telegram-pin.test.ts`.
- [ ] 1.9 README: the file, an example, who can tap. Verify: `src/readme.test.ts`.

## 2. Asking first, and the command list (PR 2, about 350 lines)

Until this ships, the parser refuses `ask`, `confirm` and `command_list` with "not available yet".

- [ ] 2.1 `ask` and `confirm` through the connector's menu, checked again at the pick. Verify: `src/card-tap.test.ts`.
- [ ] 2.2 `command_list`: order, left out, added actions, names that collide; typed actions run with the gates of session commands. Verify: `src/commandmenu.test.ts`, `src/commands.test.ts`.

## 3. The Mini App (PR 3, about 350 lines)

Until this ships, the parser refuses `app_session` with "not available yet".

- [ ] 3.1 The session detail carries the resolved rows, without prompt texts; the `button` action runs one. Verify: `src/core/miniapp.test.ts`.
- [ ] 3.2 The session screen draws them, with confirm and choices; with no file it is as today. Verify: `miniapp/views.test.js`, `miniapp/views.qa.test.js`, `miniapp/controller.test.js`.

## 4. Cards drawn by the message core: the bridge's part (PR 4, about 200 lines)

Can be built before the core's part: without `button_rows` nothing is sent.

- [ ] 4.1 `rows` with the status card and the turn card when the core names `button_rows`, without prompt texts; otherwise as today. Files: `src/sb.ts`, `src/bridge.ts`, `src/buttons.ts` (about 60). Verify: `src/sb-cards.test.ts` (about 70).
- [ ] 4.2 `command.in` with the name `button`: fingerprint, conditions, run, and the status sent again when stale. Files: `src/sbchat.ts`, `src/bridge.ts` (about 30). Verify: `src/sb-cards.test.ts` (about 40).

## 5. The message core (its own repository, about 250 lines)

- [ ] 5.1 The contract: `rows` in the events of the status card and the turn card, in the message to a channel, and the feature `button_rows`. Two schema files with valid and invalid examples (about 90).
- [ ] 5.2 The hub checks the limits, drops all rows when one is wrong, and passes them on to a channel that declares `button_rows`; `chat.state` names the feature only when a running channel does. Two source files (about 70) and their tests (about 90).

## 6. The chat plugin of the message core (its own repository, about 300 lines)

Needs 5.1.

- [ ] 6.1 Draws rows, keeps each action and its `tap` with the sent message, and edits a card when only its rows changed. Three source files (about 90) and tests (about 90).
- [ ] 6.2 The tap: the action must be kept for that message; `group` accepts members of the paired chat, anything else only the operator; random input never gives an action that was not drawn. One source file (about 40) and tests (about 80).

## 7. Check on a real chat

- [ ] 7.1 With no file, the cards look as before. Add a prompt button, tap it, edit its text, tap the old card: refused. Break the file: the message arrives and the buttons stay. Verify: the steps and what was seen, in the pull request.
- [ ] 7.2 The same steps on a card drawn by the message core. The change is finished, archived and announced only after this.
