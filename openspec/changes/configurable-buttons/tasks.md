Each test is written first and seen to fail.

## 1. The file and the two cards (PR 1, about 800 lines)

- [ ] 1.1 The defaults in the new format, and the resolver: with no file, both cards have the labels, rows and conditions of today. Verify: `src/buttons.test.ts`, and the button checks of `src/turncard.test.ts` and `src/connectors/telegram-pin.test.ts` with only the callback data changed.
- [ ] 1.2 The parser: every rule of the format, one error with its path, no content in the message; random input never throws and never gives an action outside the four types. Verify: `src/buttons.test.ts`.
- [ ] 1.3 `docs/buttons/`: schema, rules, valid and invalid examples. Verify: `src/buttons.test.ts` runs every example.
- [ ] 1.4 Taps by id and fingerprint; a stale tap is refused and the card redrawn; old `ctl:` and `chatoff` buttons do what they did; only the owner is accepted. Verify: `src/card-tap.test.ts`.
- [ ] 1.5 Stop chat is added when it is left out, and cannot be redefined. Verify: `src/buttons.test.ts`.
- [ ] 1.6 The pinned card's fields, also in the text sent to a message core. Verify: `src/connectors/telegram-render.test.ts`, `src/sb-cards.test.ts`.
- [ ] 1.7 Reload, last good copy, one message per broken content, redraw when only the buttons changed. Verify: `src/server.test.ts`, `src/connectors/telegram-pin.test.ts`.
- [ ] 1.8 README: the file, an example, who can tap. Verify: `src/readme.test.ts`.

## 2. Asking first, and the command list (PR 2, about 350 lines)

Until this ships, the parser refuses `ask`, `confirm` and `command_list` with "not available yet".

- [ ] 2.1 `ask` and `confirm` through the connector's menu, checked again at the pick. Verify: `src/card-tap.test.ts`.
- [ ] 2.2 `command_list`: order, left out, added actions, names that collide; typed actions run with the gates of session commands. Verify: `src/commandmenu.test.ts`, `src/commands.test.ts`.

## 3. The Mini App (PR 3, about 350 lines)

Until this ships, the parser refuses `app_session` with "not available yet".

- [ ] 3.1 The session detail carries the resolved rows, without prompt texts; the `button` action runs one. Verify: `src/core/miniapp.test.ts`.
- [ ] 3.2 The session screen draws them, with confirm and choices; with no file it is as today. Verify: `miniapp/views.test.js`, `miniapp/views.qa.test.js`, `miniapp/controller.test.js`.

## 4. Check on a real chat

- [ ] 4.1 With no file, the cards look as before. Add a prompt button, tap it, edit its text, tap the old card: refused. Break the file: the message arrives and the buttons stay. Verify: the steps and what was seen, in the pull request.
