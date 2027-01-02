# Changelog

## [0.60.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.59.0...v0.60.0) (2027-01-02)


### Features

* **sb:** mark open sessions and tidy the topics of direct mode ([#276](https://github.com/mrmm-labs/opencode-oob-bridge/issues/276)) ([c2c638f](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c2c638fc10e774c8a9b2bd06be957e10734fc941))
* **sb:** questions, steering, held messages and failures as in direct ([#284](https://github.com/mrmm-labs/opencode-oob-bridge/issues/284)) ([a8a6e0b](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a8a6e0b53f0f3751ae8df7147c2cdad785714efd))
* **sb:** transcribe voice notes with a local program ([bc51c81](https://github.com/mrmm-labs/opencode-oob-bridge/commit/bc51c813cc7a95d0448a5b8464c044de5188ce63))
* **sb:** transcribe voice notes with a local program ([b736ae4](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b736ae4ebfa065a28b2728ba72de2f70b1e98a0f))
* **telegram:** buttons that ask first, and a command list from the file ([62e7643](https://github.com/mrmm-labs/opencode-oob-bridge/commit/62e7643190b08919d14abd5bd232df5bf7a09e91))
* **telegram:** buttons that ask first, and a command list from the file ([ca7bd52](https://github.com/mrmm-labs/opencode-oob-bridge/commit/ca7bd52dd0cf74a3b64f907fb97c3f590c8e6466))
* **telegram:** card buttons and lines from a settings file ([b31801d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b31801d621a9e8dd0b3efc562a027cf3aab89d84))
* **telegram:** card buttons and lines from a settings file ([c1bb896](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c1bb8962e6f9e72615b9b30be30cf2594b59c4f4))


### Bug Fixes

* **bridge:** keep a line about the settings until it is sent ([#303](https://github.com/mrmm-labs/opencode-oob-bridge/issues/303)) ([9830eba](https://github.com/mrmm-labs/opencode-oob-bridge/commit/9830ebacd34333e5d34dff233595b6c49fb7ef32))
* **chat:** tables are readable on a phone ([#301](https://github.com/mrmm-labs/opencode-oob-bridge/issues/301)) ([9de3a63](https://github.com/mrmm-labs/opencode-oob-bridge/commit/9de3a637c1123182eb9a087aee152899147b4e1d))
* **sb:** page long menus and list each model once ([#286](https://github.com/mrmm-labs/opencode-oob-bridge/issues/286)) ([e166ef2](https://github.com/mrmm-labs/opencode-oob-bridge/commit/e166ef29be2c30e7ac1869abfb12a39246fed759))
* **sb:** settle the card of a held message in place ([#294](https://github.com/mrmm-labs/opencode-oob-bridge/issues/294)) ([8c439a5](https://github.com/mrmm-labs/opencode-oob-bridge/commit/8c439a5c8d93eb752013aad3e9b2c8d3f07c0939))
* **telegram:** give interrupt one name, and name the commands that new settings open ([#297](https://github.com/mrmm-labs/opencode-oob-bridge/issues/297)) ([0ee95a1](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0ee95a1efeefd716615b85a49854c8284591307c))
* **telegram:** harden the button settings after review ([59d04e8](https://github.com/mrmm-labs/opencode-oob-bridge/commit/59d04e85b585a907876bf52d0a66b526eec61ca3))
* **telegram:** tell every change of the button settings, and take digits in added commands ([#298](https://github.com/mrmm-labs/opencode-oob-bridge/issues/298)) ([e20e05b](https://github.com/mrmm-labs/opencode-oob-bridge/commit/e20e05b8b82f8701114a9970dafa47fac3c15b59))
* tell a permission only when it still waits after 15 seconds ([#293](https://github.com/mrmm-labs/opencode-oob-bridge/issues/293)) ([47b080d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/47b080d198213f65b65195980a0205299641b25d))

## [0.59.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.58.0...v0.59.0) (2026-12-26)


### Features

* **log:** give every log line ts, level and svc ([#264](https://github.com/mrmm-labs/opencode-oob-bridge/issues/264)) ([c207f86](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c207f86972152f598ca78bfd3474715b6a19038e))
* **sb:** run chat commands through the direct-mode guards ([#247](https://github.com/mrmm-labs/opencode-oob-bridge/issues/247)) ([10e130e](https://github.com/mrmm-labs/opencode-oob-bridge/commit/10e130e5409472a16e99aa25220cd81f5e25c1c5))
* **sb:** sign in to the mini app by Telegram's Ed25519 signature ([#245](https://github.com/mrmm-labs/opencode-oob-bridge/issues/245)) ([24c413d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/24c413df28e6ebb91cb1fd9f04e4c91ed4d73eb2))
* **verify:** compare an install with the archive of its release ([#265](https://github.com/mrmm-labs/opencode-oob-bridge/issues/265)) ([a46d3b3](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a46d3b35bf78ad0d185e3a9a96ac006e9c251af1))


### Bug Fixes

* **away:** a failed ioreg or loginctl is an unknown lock, not "not locked" ([#261](https://github.com/mrmm-labs/opencode-oob-bridge/issues/261)) ([2370aca](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2370aca8738dbc02e465404678cdc38a2cff2741)), closes [#252](https://github.com/mrmm-labs/opencode-oob-bridge/issues/252)
* **chat:** close the gaps in chat.deny on every send ([#250](https://github.com/mrmm-labs/opencode-oob-bridge/issues/250)) ([e0801c6](https://github.com/mrmm-labs/opencode-oob-bridge/commit/e0801c679257a34c439d6299ea556e1ef3308327))
* **control:** a failed sqlite3 probe is unknown, not nothing suspended ([#260](https://github.com/mrmm-labs/opencode-oob-bridge/issues/260)) ([ab9a686](https://github.com/mrmm-labs/opencode-oob-bridge/commit/ab9a6862f77baf4209bec56950f902208e262cdb)), closes [#251](https://github.com/mrmm-labs/opencode-oob-bridge/issues/251)
* **log:** warn for failures, and never throw for bad fields ([#266](https://github.com/mrmm-labs/opencode-oob-bridge/issues/266)) ([3b81d53](https://github.com/mrmm-labs/opencode-oob-bridge/commit/3b81d53134442cc4c1c773b8b2bfc7cc045181ab))
* **permissions:** allow from the chat only what was shown in full ([#270](https://github.com/mrmm-labs/opencode-oob-bridge/issues/270)) ([061fe61](https://github.com/mrmm-labs/opencode-oob-bridge/commit/061fe61997bc35aeb38b8146a830a989fa74ab80))
* **sb:** publish session notices and trace the link ([#248](https://github.com/mrmm-labs/opencode-oob-bridge/issues/248)) ([5fd0d90](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5fd0d902b591c739dee31bfe7ac12065dbf7e08b))
* **sb:** show Mac prompts, honour chat.deny on every send ([#249](https://github.com/mrmm-labs/opencode-oob-bridge/issues/249)) ([571ff59](https://github.com/mrmm-labs/opencode-oob-bridge/commit/571ff5905a477f5ceb4d2ca4fae165f4fd4c24e1))
* **sb:** start with a damaged topics file ([#269](https://github.com/mrmm-labs/opencode-oob-bridge/issues/269)) ([5f87e5c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5f87e5c173646cec196cbdae42799832ee64c5b0))
* **topics:** say why a close failed, and close quiet topics in sb mode ([#267](https://github.com/mrmm-labs/opencode-oob-bridge/issues/267)) ([48d202f](https://github.com/mrmm-labs/opencode-oob-bridge/commit/48d202f3cc87fe179e2bf7d7e1fc4d394464c067))
* **version:** a failed git is an unknown state, not "no checkout" ([#263](https://github.com/mrmm-labs/opencode-oob-bridge/issues/263)) ([6cc8a2c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/6cc8a2c5145b4b626d154ba72e87a39bc64d5df9)), closes [#253](https://github.com/mrmm-labs/opencode-oob-bridge/issues/253)

## [0.58.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.57.0...v0.58.0) (2026-12-26)


### Features

* give the session the files the operator sends under sb ([#230](https://github.com/mrmm-labs/opencode-oob-bridge/issues/230)) ([6cfda6c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/6cfda6cd159e93aead084e8af05d15a8379fad99))
* **sb:** show a reply while it grows ([#234](https://github.com/mrmm-labs/opencode-oob-bridge/issues/234)) ([153e80a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/153e80ac79153244ab6c044e4e6b75ed590290aa))
* **sb:** status card, turn card fields and card buttons ([#236](https://github.com/mrmm-labs/opencode-oob-bridge/issues/236)) ([b63fd6c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b63fd6c56f5f00ed40aecd2b574643e97b3442ea))
* **sb:** the core decides away; publish input and gate nothing ([#243](https://github.com/mrmm-labs/opencode-oob-bridge/issues/243)) ([72681c5](https://github.com/mrmm-labs/opencode-oob-bridge/commit/72681c5c12a75a07120426cde2bd96c16354c371))
* **telegram:** /station shows a machine and runs its fixed controls ([#233](https://github.com/mrmm-labs/opencode-oob-bridge/issues/233)) ([f74525b](https://github.com/mrmm-labs/opencode-oob-bridge/commit/f74525bb8cc74f8abcff1ffa2b3b53191994267f))


### Bug Fixes

* a session turned off during a turn publishes no more of it ([#244](https://github.com/mrmm-labs/opencode-oob-bridge/issues/244)) ([bbbd2eb](https://github.com/mrmm-labs/opencode-oob-bridge/commit/bbbd2eb8fbb91cbb769fb2d73d8a25b0b6f2f17a))
* leave .pgpass, .git-credentials and tfstate files out of diffs and file sends ([#237](https://github.com/mrmm-labs/opencode-oob-bridge/issues/237)) ([5d3f56d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5d3f56d54e49e0751f2a75d7161dcb891337a38c))
* **telegram:** keep topic closes queued while present, log every close not done ([#235](https://github.com/mrmm-labs/opencode-oob-bridge/issues/235)) ([cb9202d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/cb9202d1ddcf5d93d365407149a4562d072f76ef))
* **turncard:** mask secrets before cutting the summary ([#238](https://github.com/mrmm-labs/opencode-oob-bridge/issues/238)) ([e15a288](https://github.com/mrmm-labs/opencode-oob-bridge/commit/e15a28823cbb1e39eb56393f2db069675ef2fd35))

## [0.57.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.56.0...v0.57.0) (2026-12-25)


### Features

* scan the contents of a file before oob_send_file sends it ([#227](https://github.com/mrmm-labs/opencode-oob-bridge/issues/227)) ([86af971](https://github.com/mrmm-labs/opencode-oob-bridge/commit/86af971092978fc1655b65b2dc6b1a9f36e99d81))

## [0.56.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.55.1...v0.56.0) (2026-12-25)


### Features

* **sb:** remember applied chat events so the core can hand one on again ([#221](https://github.com/mrmm-labs/opencode-oob-bridge/issues/221)) ([119ea35](https://github.com/mrmm-labs/opencode-oob-bridge/commit/119ea3580c229d22ef5cadde36041c37aa76805d))


### Bug Fixes

* approve only what was shown in full ([#224](https://github.com/mrmm-labs/opencode-oob-bridge/issues/224)) ([f31de24](https://github.com/mrmm-labs/opencode-oob-bridge/commit/f31de24a14b64afe3005e4547257f0583d386404))
* one secret-file exclusion for every diff and file ([#225](https://github.com/mrmm-labs/opencode-oob-bridge/issues/225)) ([105c55a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/105c55ab4c082027df5878b2995b4e0a509bfd85))
* **sb:** answer a question asked before a restart ([#223](https://github.com/mrmm-labs/opencode-oob-bridge/issues/223)) ([1d30d1d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/1d30d1defc4d9c652efee4664760fbc84d2c2169))
* timing flakes in the reply and reaction tests ([#226](https://github.com/mrmm-labs/opencode-oob-bridge/issues/226)) ([92e650b](https://github.com/mrmm-labs/opencode-oob-bridge/commit/92e650bc980f2995867039f4bde5ea7f8013695e))

## [0.55.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.55.0...v0.55.1) (2026-12-24)


### Bug Fixes

* **deps:** ws 8.23.4, and fail on a high or critical advisory in shipped dependencies ([#218](https://github.com/mrmm-labs/opencode-oob-bridge/issues/218)) ([006877f](https://github.com/mrmm-labs/opencode-oob-bridge/commit/006877fbf6d263d3754a8bee88902778b5d34deb))
* **sb:** read the operator's chat for every session with chat on ([#215](https://github.com/mrmm-labs/opencode-oob-bridge/issues/215)) ([b40186c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b40186cec6c02cfb2bf44d676e9aec2fcf5cf536))
* **telegram:** a pending final-reply retry survives a restart ([#217](https://github.com/mrmm-labs/opencode-oob-bridge/issues/217)) ([6e14a9f](https://github.com/mrmm-labs/opencode-oob-bridge/commit/6e14a9fa323cab960c0dfbb2cb3e89bdf0f669ef))
* **telegram:** hold a muted retry until you are away, and keep a reply from its first try ([#219](https://github.com/mrmm-labs/opencode-oob-bridge/issues/219)) ([05f86fe](https://github.com/mrmm-labs/opencode-oob-bridge/commit/05f86fe4882ffc5cedf4eaddd5674759aac773c7))

## [0.55.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.54.0...v0.55.0) (2026-12-24)


### Features

* **sb:** publish the session chat flag to the core ([#206](https://github.com/mrmm-labs/opencode-oob-bridge/issues/206)) ([b15f61d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b15f61d68c0b2d334c1d4689eee5108d8f5da589))
* **sb:** report a finished turn's text and card to the core ([#207](https://github.com/mrmm-labs/opencode-oob-bridge/issues/207)) ([0d31d7f](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0d31d7fe21aeaf6e83a8bd8d6d2ef714af7412ed))
* **sb:** send files and the diff out through the message core ([#211](https://github.com/mrmm-labs/opencode-oob-bridge/issues/211)) ([3592e27](https://github.com/mrmm-labs/opencode-oob-bridge/commit/3592e2763bd3e3d270ba19d2fac86bdb5d066e96))


### Bug Fixes

* an owner option so only the OpenCode service hosts the bridge ([#204](https://github.com/mrmm-labs/opencode-oob-bridge/issues/204)) ([c2b06d2](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c2b06d2e4e126bbd6e6910270a4d89d25a577585))
* **otel:** back off and log once while the collector is away ([#214](https://github.com/mrmm-labs/opencode-oob-bridge/issues/214)) ([0075231](https://github.com/mrmm-labs/opencode-oob-bridge/commit/00752313a8fcb15e8afaf6ba25570b8b8847f166))
* **sb:** keep secret files out of the diff, and say a refused file in the topic ([#212](https://github.com/mrmm-labs/opencode-oob-bridge/issues/212)) ([a29ec95](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a29ec9545c8ca43a00e901b30761f07ae59479c1))
* **sb:** say a cut reply is cut, with its length ([#210](https://github.com/mrmm-labs/opencode-oob-bridge/issues/210)) ([2677cd5](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2677cd5db5ecc8a2cc4087cb8b0ab619c4056cb2))
* stop masking prose after basic, bearer and token ([#209](https://github.com/mrmm-labs/opencode-oob-bridge/issues/209)) ([1b564b8](https://github.com/mrmm-labs/opencode-oob-bridge/commit/1b564b88151c47a45725b87eb09a59ac70767757))
* **telegram:** keep retrying a final reply through connection resets ([#213](https://github.com/mrmm-labs/opencode-oob-bridge/issues/213)) ([c825be1](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c825be161f57d12c66b4deecf07bfd46a8e1ab2d))
* **telegram:** stop retrying the close of a topic that is gone ([#208](https://github.com/mrmm-labs/opencode-oob-bridge/issues/208)) ([896071d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/896071d2bf99b47ccc976c741e15f6a51f0dcd50))

## [0.54.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.53.4...v0.54.0) (2026-12-23)


### Features

* an sb transport that reports to an external message core ([#202](https://github.com/mrmm-labs/opencode-oob-bridge/issues/202)) ([cf38017](https://github.com/mrmm-labs/opencode-oob-bridge/commit/cf3801711b6fa705d742393411691f9220dd549b))


### Bug Fixes

* /topics closes idle shared agents topics and they reopen on use ([#198](https://github.com/mrmm-labs/opencode-oob-bridge/issues/198)) ([2a9e90e](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2a9e90e821dfce9268779bc597ad13aacb2be601))
* **chat:** a message held behind a question is sent once it is answered ([#201](https://github.com/mrmm-labs/opencode-oob-bridge/issues/201)) ([4326f33](https://github.com/mrmm-labs/opencode-oob-bridge/commit/4326f331ac1e3b2974e74e93963771d1f58a09ad))
* **telegram:** a muted start no longer marks the app pin failed ([#199](https://github.com/mrmm-labs/opencode-oob-bridge/issues/199)) ([bfecbe6](https://github.com/mrmm-labs/opencode-oob-bridge/commit/bfecbe6bc77d5872e35f1ee539c28eb2dfddfd69))
* **telegram:** an album reaches the session as one message with every file ([#200](https://github.com/mrmm-labs/opencode-oob-bridge/issues/200)) ([0eaf76e](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0eaf76e8bf74bdb3b19e8aeb6a05f3d724a7a95f))
* worktrees of one repository share one agents topic ([#196](https://github.com/mrmm-labs/opencode-oob-bridge/issues/196)) ([da3887a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/da3887a7d277ccd1094d271d58b7e255e214e349))

## [0.53.4](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.53.3...v0.53.4) (2026-12-01)


### Bug Fixes

* the TUI does not wait for the first poll, and polls back off while the bridge is unreachable ([#194](https://github.com/mrmm-labs/opencode-oob-bridge/issues/194)) ([332d0ab](https://github.com/mrmm-labs/opencode-oob-bridge/commit/332d0ab07269ff98f548e656201b35837599c38a))

## [0.53.3](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.53.2...v0.53.3) (2026-11-28)


### Bug Fixes

* close idle topics after 30 minutes, skip app message in closed topics ([#192](https://github.com/mrmm-labs/opencode-oob-bridge/issues/192)) ([eb8d51c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/eb8d51cbdc60b18582d99bcdc27b113860630c42))

## [0.53.2](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.53.1...v0.53.2) (2026-11-28)


### Bug Fixes

* save documents the model cannot take inline instead of refusing them ([#190](https://github.com/mrmm-labs/opencode-oob-bridge/issues/190)) ([804f142](https://github.com/mrmm-labs/opencode-oob-bridge/commit/804f142d2428bbc047f21c884e846938c26a2bad))

## [0.53.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.53.0...v0.53.1) (2026-11-27)


### Bug Fixes

* /topics keeps the topic of a session open in a TUI ([#188](https://github.com/mrmm-labs/opencode-oob-bridge/issues/188)) ([02b0422](https://github.com/mrmm-labs/opencode-oob-bridge/commit/02b04223f5b145f217bc609a52227e2e670a084b))

## [0.53.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.52.0...v0.53.0) (2026-11-27)


### Features

* mark the topic of a session open in a TUI, and a switch for subagent cards ([#186](https://github.com/mrmm-labs/opencode-oob-bridge/issues/186)) ([b080689](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b080689b0ee6d95ca3b85eb137686dfc711267bd))

## [0.52.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.51.0...v0.52.0) (2026-11-27)


### Features

* a card per subagent in its parent's topic ([#184](https://github.com/mrmm-labs/opencode-oob-bridge/issues/184)) ([c759b6c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c759b6cabd540f959f7a1a3dda15904a87751196))

## [0.51.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.50.0...v0.51.0) (2026-11-27)


### Features

* tidy topics on request and close and reopen them by session state ([#182](https://github.com/mrmm-labs/opencode-oob-bridge/issues/182)) ([1be1536](https://github.com/mrmm-labs/opencode-oob-bridge/commit/1be153625e1a0352f7cb6fedab14d8617ac15bb9))

## [0.50.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.49.0...v0.50.0) (2026-11-26)


### Features

* close the topics of idle headless sessions ([#180](https://github.com/mrmm-labs/opencode-oob-bridge/issues/180)) ([39293da](https://github.com/mrmm-labs/opencode-oob-bridge/commit/39293da513e7b99a3bd8ec4908420d662d0dbaf3))


### Bug Fixes

* answer card taps at once and show their delivery state ([#178](https://github.com/mrmm-labs/opencode-oob-bridge/issues/178)) ([0a0c308](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0a0c3087650d58c741fd13f86a316168db1a5cff))
* only input at the Mac counts as presence, and held questions go out when away ([#181](https://github.com/mrmm-labs/opencode-oob-bridge/issues/181)) ([2fc4ada](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2fc4adae5df35ffe1dc8a63e6c46f498dbf8035c))

## [0.49.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.48.0...v0.49.0) (2026-11-25)


### Features

* confirmed owner-only Interrupt for a busy session ([#176](https://github.com/mrmm-labs/opencode-oob-bridge/issues/176)) ([5cb4bf1](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5cb4bf10acd1c65f42d910656a7e034c68b36cc9))

## [0.48.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.47.0...v0.48.0) (2026-11-25)


### Features

* headless sessions share one Telegram topic per project ([#174](https://github.com/mrmm-labs/opencode-oob-bridge/issues/174)) ([ccbaff4](https://github.com/mrmm-labs/opencode-oob-bridge/commit/ccbaff416dd08f58c0a4ce84c1531f20b0ffb712))

## [0.47.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.46.1...v0.47.0) (2026-11-24)


### Features

* stay quiet while present, route by presence rules, budget Telegram sends ([#172](https://github.com/mrmm-labs/opencode-oob-bridge/issues/172)) ([0f32a65](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0f32a6525fb2f19f9b399f59de92eda975098959))

## [0.46.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.46.0...v0.46.1) (2026-11-24)


### Bug Fixes

* make the /qa instruction generic for any project ([#170](https://github.com/mrmm-labs/opencode-oob-bridge/issues/170)) ([ecd137d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/ecd137dd9f9e909d41b1a28d03b3b8d570e217c9))

## [0.46.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.45.1...v0.46.0) (2026-11-24)


### Features

* /qa and /update, with buttons on the cards and in the app ([#168](https://github.com/mrmm-labs/opencode-oob-bridge/issues/168)) ([71f6b2f](https://github.com/mrmm-labs/opencode-oob-bridge/commit/71f6b2fc2b7e7f29a5057a7ddc9878edfa8948df))

## [0.45.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.45.0...v0.45.1) (2026-11-23)


### Bug Fixes

* send agent ids, refuse unknown agents early, mark sessions that never started ([#166](https://github.com/mrmm-labs/opencode-oob-bridge/issues/166)) ([db00cfc](https://github.com/mrmm-labs/opencode-oob-bridge/commit/db00cfca686ad7b91fad1d9b862360d9beed6d74))

## [0.45.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.44.1...v0.45.0) (2026-11-23)


### Features

* named channels on the relay link, and a client that stops when replaced ([#162](https://github.com/mrmm-labs/opencode-oob-bridge/issues/162)) ([fb51c52](https://github.com/mrmm-labs/opencode-oob-bridge/commit/fb51c527572aa1a0d47a3d870eda6f19eea4d0fe))

## [0.44.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.44.0...v0.44.1) (2026-11-23)


### Bug Fixes

* withdraw pending prompts that OpenCode no longer lists and count only confirmed ones ([#160](https://github.com/mrmm-labs/opencode-oob-bridge/issues/160)) ([2c56fdb](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2c56fdb7b9a36f92e5bbc4dcd5a1186bf088b9fa))

## [0.44.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.43.0...v0.44.0) (2026-11-23)


### Features

* one-tap questions with long options, recommended marked with a star ([#154](https://github.com/mrmm-labs/opencode-oob-bridge/issues/154)) ([d2f4c7d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/d2f4c7d029c0ab0aa70ae1ff9586f0e30f06e241))

## [0.43.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.42.0...v0.43.0) (2026-11-22)


### Features

* report what is still pending in the status and the version answer ([#150](https://github.com/mrmm-labs/opencode-oob-bridge/issues/150)) ([c752f14](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c752f14990232ed716df21fbe955c72c5f4b8556))

## [0.42.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.41.0...v0.42.0) (2026-11-22)


### Features

* answer every question on one screen in the app, with a draft kept on the phone ([#148](https://github.com/mrmm-labs/opencode-oob-bridge/issues/148)) ([6bec9dc](https://github.com/mrmm-labs/opencode-oob-bridge/commit/6bec9dcb63f3284242b5ce2b3562311eb58a8c6c))

## [0.41.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.40.0...v0.41.0) (2026-11-22)


### Features

* approvals are answered only in the app, sent to a DM or an Approvals topic ([#146](https://github.com/mrmm-labs/opencode-oob-bridge/issues/146)) ([9e7ae98](https://github.com/mrmm-labs/opencode-oob-bridge/commit/9e7ae989def7bf6317626b6fea4eae4338abc392))

## [0.40.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.39.3...v0.40.0) (2026-11-22)


### Features

* a form OpenCode drops is withdrawn, not answered ([#145](https://github.com/mrmm-labs/opencode-oob-bridge/issues/145)) ([f3cd272](https://github.com/mrmm-labs/opencode-oob-bridge/commit/f3cd272763eac9077b55b6a8b55d8440d470eb18))
* one-tap questions in chats, the rest in the app; remove the stepper ([#143](https://github.com/mrmm-labs/opencode-oob-bridge/issues/143)) ([94ea294](https://github.com/mrmm-labs/opencode-oob-bridge/commit/94ea294562b44645acc3c428d5213b7ec9f205e1))

## [0.39.3](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.39.2...v0.39.3) (2026-11-22)


### Bug Fixes

* keep question buttons working after a restart, log every tap ([#140](https://github.com/mrmm-labs/opencode-oob-bridge/issues/140)) ([0101eaa](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0101eaabb172d54ad75a8ae06d8a4dfb657401c8))

## [0.39.2](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.39.1...v0.39.2) (2026-11-22)


### Bug Fixes

* show a finished enrolment as done and ignore repeat taps ([#138](https://github.com/mrmm-labs/opencode-oob-bridge/issues/138)) ([57cb7bd](https://github.com/mrmm-labs/opencode-oob-bridge/commit/57cb7bddf98cc2fd455e103d03114ebc1b830292))

## [0.39.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.39.0...v0.39.1) (2026-11-22)


### Bug Fixes

* share an open enrolment between plugin instances ([#136](https://github.com/mrmm-labs/opencode-oob-bridge/issues/136)) ([efa4435](https://github.com/mrmm-labs/opencode-oob-bridge/commit/efa44351af12f2e9bd7e739dec3f03ce7d9e043d))

## [0.39.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.38.0...v0.39.0) (2026-11-22)


### Features

* mask outbound text through a local secret scrub socket ([#134](https://github.com/mrmm-labs/opencode-oob-bridge/issues/134)) ([5f3c1ae](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5f3c1aede19a59425fcf7f97f71c6b3e432e5601))

## [0.38.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.37.2...v0.38.0) (2026-11-22)


### Features

* redo the Mini App screens in Telegram's style, with names, search, sections and a chat view ([#132](https://github.com/mrmm-labs/opencode-oob-bridge/issues/132)) ([18c106d](https://github.com/mrmm-labs/opencode-oob-bridge/commit/18c106d9e938f2f7fefc266231790b2af6470850))

## [0.37.2](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.37.1...v0.37.2) (2026-11-22)


### Bug Fixes

* keep streamed text the reader has seen, retry a failed final ([#130](https://github.com/mrmm-labs/opencode-oob-bridge/issues/130)) ([3c045db](https://github.com/mrmm-labs/opencode-oob-bridge/commit/3c045db4d8af75b8081a256e5250f8774533c70f))

## [0.37.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.37.0...v0.37.1) (2026-11-22)


### Bug Fixes

* stop the Mini App running a cached copy, say why Face ID is unavailable, and show the build and uptime ([#128](https://github.com/mrmm-labs/opencode-oob-bridge/issues/128)) ([d18fa06](https://github.com/mrmm-labs/opencode-oob-bridge/commit/d18fa06f9158eccdbcef525e1e08c12202edb856))

## [0.37.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.36.2...v0.37.0) (2026-11-22)


### Features

* pair by QR code, and open the session an Open button names ([#126](https://github.com/mrmm-labs/opencode-oob-bridge/issues/126)) ([a0b120c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a0b120cc96446a9ec0db197aeb80fc82e8bd0a5e))

## [0.36.2](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.36.1...v0.36.2) (2026-11-22)


### Bug Fixes

* close prompts OpenCode no longer holds, and send what waited behind them ([#124](https://github.com/mrmm-labs/opencode-oob-bridge/issues/124)) ([cc140b1](https://github.com/mrmm-labs/opencode-oob-bridge/commit/cc140b1ded7b4ff793ebf9d21cd8b06ffc9aa52a))

## [0.36.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.36.0...v0.36.1) (2026-11-22)


### Bug Fixes

* keep the Mini App stream live on older iPhones, use Telegram's biometric manager, and say why a request is refused ([#122](https://github.com/mrmm-labs/opencode-oob-bridge/issues/122)) ([87ab28b](https://github.com/mrmm-labs/opencode-oob-bridge/commit/87ab28b68ac1e490907b345736d7ca844bb5cf3c))

## [0.36.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.35.0...v0.36.0) (2026-11-21)


### Features

* oob_send_file tool sends a file to the session topic ([#120](https://github.com/mrmm-labs/opencode-oob-bridge/issues/120)) ([03da3d7](https://github.com/mrmm-labs/opencode-oob-bridge/commit/03da3d7f60d0252aa7c774092416c82d91c6d289))

## [0.35.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.34.0...v0.35.0) (2026-11-21)


### Features

* show where prompts and answers came from in a Telegram topic ([#118](https://github.com/mrmm-labs/opencode-oob-bridge/issues/118)) ([2d1a9a5](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2d1a9a5379fa6519c1b08bde340e470781a90ada))

## [0.34.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.33.0...v0.34.0) (2026-11-21)


### Features

* show markdown tables readably in Telegram ([#116](https://github.com/mrmm-labs/opencode-oob-bridge/issues/116)) ([3bb5765](https://github.com/mrmm-labs/opencode-oob-bridge/commit/3bb5765567b421eea740778ab0b9ad11329524cd))

## [0.33.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.32.1...v0.33.0) (2026-11-21)


### Features

* one edited digest for permissions that a chat cannot answer ([#114](https://github.com/mrmm-labs/opencode-oob-bridge/issues/114)) ([d055312](https://github.com/mrmm-labs/opencode-oob-bridge/commit/d055312fed3215e078f174e4d16d34749497a981))

## [0.32.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.32.0...v0.32.1) (2026-11-21)


### Bug Fixes

* answer questions from a channel through the service, with no window open ([#112](https://github.com/mrmm-labs/opencode-oob-bridge/issues/112)) ([a52d08a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a52d08a593ea71b13cc4f2fae1f6eee940ae1c8c))

## [0.32.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.31.0...v0.32.0) (2026-11-21)


### Features

* link.allowHosts for wss hosts and an optional pre-shared link key ([#110](https://github.com/mrmm-labs/opencode-oob-bridge/issues/110)) ([e8c21d2](https://github.com/mrmm-labs/opencode-oob-bridge/commit/e8c21d2359b80f20e4af7349eab14aaa10943c45))
* say where to write in a topic with no session, log the loaded version ([#108](https://github.com/mrmm-labs/opencode-oob-bridge/issues/108)) ([df6e707](https://github.com/mrmm-labs/opencode-oob-bridge/commit/df6e707d93b08b9c94b9e1b28b48f17d82c5779f))

## [0.31.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.30.0...v0.31.0) (2026-11-21)


### Features

* trace every Telegram update and send, with log levels, metrics, /trace and a dashboard ([#106](https://github.com/mrmm-labs/opencode-oob-bridge/issues/106)) ([18657ca](https://github.com/mrmm-labs/opencode-oob-bridge/commit/18657ca223f1366cee089fbe1497b46bc97d39fb))

## [0.30.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.29.1...v0.30.0) (2026-11-21)


### Features

* a reaction per stage on each message, from received to replied ([#104](https://github.com/mrmm-labs/opencode-oob-bridge/issues/104)) ([50e6dd3](https://github.com/mrmm-labs/opencode-oob-bridge/commit/50e6dd335c5cc04641734e0f6b9a649fc8681c70))

## [0.29.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.29.0...v0.29.1) (2026-11-21)


### Bug Fixes

* keep action names on one line in the Mini App info tab, and space the View patch button ([#101](https://github.com/mrmm-labs/opencode-oob-bridge/issues/101)) ([5cfc13a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5cfc13ae5d0c47e2234c01603d43a74c892f9bf9))
* steer a queued chat message in after 30 s, and retry a hung Telegram call ([#103](https://github.com/mrmm-labs/opencode-oob-bridge/issues/103)) ([7d04e86](https://github.com/mrmm-labs/opencode-oob-bridge/commit/7d04e8653bab52250a336ec1b39fb531668d0cda))

## [0.29.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.28.0...v0.29.0) (2026-11-21)


### Features

* hold a message for a session that waits on a question, and let the person choose ([#98](https://github.com/mrmm-labs/opencode-oob-bridge/issues/98)) ([2382e56](https://github.com/mrmm-labs/opencode-oob-bridge/commit/2382e56dde72f9ba130c0051dc0e2a7f123f75fd))

## [0.28.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.27.1...v0.28.0) (2026-11-21)


### Features

* a Telegram Mini App served by the core API, for sessions, diffs and forms ([#93](https://github.com/mrmm-labs/opencode-oob-bridge/issues/93)) ([4932d52](https://github.com/mrmm-labs/opencode-oob-bridge/commit/4932d52e0c3a58825f911a9e3733b6b2cacc52d5))

## [0.27.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.27.0...v0.27.1) (2026-11-21)


### Bug Fixes

* never poll one bot twice, and report a 409 as a conflict ([#94](https://github.com/mrmm-labs/opencode-oob-bridge/issues/94)) ([7b737d9](https://github.com/mrmm-labs/opencode-oob-bridge/commit/7b737d94fd1c982b3b4822aa8637e6433ae0f760))

## [0.27.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.26.0...v0.27.0) (2026-11-21)


### Features

* restart the bridge when a receive loop stops stepping, and show liveness in /oob status ([#91](https://github.com/mrmm-labs/opencode-oob-bridge/issues/91)) ([5b4cb11](https://github.com/mrmm-labs/opencode-oob-bridge/commit/5b4cb119809b834ae8e4991f55c4488f85a9df0d))

## [0.26.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.25.2...v0.26.0) (2026-11-21)


### Features

* relay with public edge, private link and dead-man receiver ([#88](https://github.com/mrmm-labs/opencode-oob-bridge/issues/88)) ([95be0b3](https://github.com/mrmm-labs/opencode-oob-bridge/commit/95be0b33b7962d4c121de2c2c64476799c4be70d))

## [0.25.2](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.25.1...v0.25.2) (2026-11-21)


### Bug Fixes

* one session the host never answers for no longer stops every reply ([#86](https://github.com/mrmm-labs/opencode-oob-bridge/issues/86)) ([12b9655](https://github.com/mrmm-labs/opencode-oob-bridge/commit/12b96558d8b598fbad9ee8f8c53785d3334d77ab))

## [0.25.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.25.0...v0.25.1) (2026-11-21)


### Bug Fixes

* write each Telegram update down before moving the offset, and log what became of it ([#84](https://github.com/mrmm-labs/opencode-oob-bridge/issues/84)) ([1a2180c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/1a2180cd385f469620653229f8a23eeefdc6e7c5))

## [0.25.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.24.0...v0.25.0) (2026-11-21)


### Features

* approvals for local tools over a unix socket, answered on Telegram ([#81](https://github.com/mrmm-labs/opencode-oob-bridge/issues/81)) ([cb8a584](https://github.com/mrmm-labs/opencode-oob-bridge/commit/cb8a584a29e55226b9ca7164d0a693c1a383f388))

## [0.24.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.23.0...v0.24.0) (2026-11-21)


### Features

* /oob version and /version show what is installed and what each half runs ([#78](https://github.com/mrmm-labs/opencode-oob-bridge/issues/78)) ([0d56796](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0d56796165295e31913bf63f0cd1c617c92e61ae))

## [0.23.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.22.0...v0.23.0) (2026-11-21)


### Features

* overnight plan, timed away and return summary ([#73](https://github.com/mrmm-labs/opencode-oob-bridge/issues/73)) ([c97f289](https://github.com/mrmm-labs/opencode-oob-bridge/commit/c97f28954ccb171c695a9324f79dc35ac25b6464))

## [0.22.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.21.0...v0.22.0) (2026-11-21)


### Features

* observed resume outcome, alert lifecycle, real-session check ([#68](https://github.com/mrmm-labs/opencode-oob-bridge/issues/68)) ([6d67e1e](https://github.com/mrmm-labs/opencode-oob-bridge/commit/6d67e1e1052e3adf5af78e2d94cde5f604eef62d))

## [0.21.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.20.0...v0.21.0) (2026-11-21)


### Features

* diff images for the turn card ([#65](https://github.com/mrmm-labs/opencode-oob-bridge/issues/65)) ([1a5291c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/1a5291c84dcdbe8c31928bc1c3621f5c39e28a0c))

## [0.20.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.19.0...v0.20.0) (2026-11-21)


### Features

* streaming limits and an opt-in draft path ([#63](https://github.com/mrmm-labs/opencode-oob-bridge/issues/63)) ([dae0592](https://github.com/mrmm-labs/opencode-oob-bridge/commit/dae0592a1821fc0429c2f41478dc585f3513cc4a))

## [0.19.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.18.0...v0.19.0) (2026-11-21)


### Features

* form stepper and opt-in remote permissions ([#59](https://github.com/mrmm-labs/opencode-oob-bridge/issues/59)) ([6b34308](https://github.com/mrmm-labs/opencode-oob-bridge/commit/6b34308d968b4ae7d825a37b5792073b8ae81cd8))

## [0.18.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.17.0...v0.18.0) (2026-11-21)


### Features

* quiet hours and a daily digest ([#57](https://github.com/mrmm-labs/opencode-oob-bridge/issues/57)) ([54ffe03](https://github.com/mrmm-labs/opencode-oob-bridge/commit/54ffe036faa9ef0e92c84c7574e853c772e3d931))

## [0.17.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.16.0...v0.17.0) (2026-11-21)


### Features

* turn card with diff, continue and stop ([#54](https://github.com/mrmm-labs/opencode-oob-bridge/issues/54)) ([36c009b](https://github.com/mrmm-labs/opencode-oob-bridge/commit/36c009bbfd5fb5fcd58815007990e711b8c52f4e))

## [0.16.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.15.0...v0.16.0) (2026-11-21)


### Features

* command menu with undo, resume, afk and digest ([#51](https://github.com/mrmm-labs/opencode-oob-bridge/issues/51)) ([42f4370](https://github.com/mrmm-labs/opencode-oob-bridge/commit/42f437064fde25be4b8d70dffa8e6c77e7a71915))

## [0.15.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.14.0...v0.15.0) (2026-11-21)


### Features

* dead-man heartbeat to a configured receiver ([#48](https://github.com/mrmm-labs/opencode-oob-bridge/issues/48)) ([1dbc2f8](https://github.com/mrmm-labs/opencode-oob-bridge/commit/1dbc2f8d3598b9cd3f090dcdf4a829d935a9744d))

## [0.14.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.13.2...v0.14.0) (2026-11-21)


### Features

* core API with one action set, view-models and /v1 HTTP+SSE ([#45](https://github.com/mrmm-labs/opencode-oob-bridge/issues/45)) ([0ec928c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/0ec928c96c135d18d0a2abb6cb629506356e2d05))

## [0.13.2](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.13.1...v0.13.2) (2026-11-21)


### Bug Fixes

* **server:** answer the RPC with JSON values only ([#41](https://github.com/mrmm-labs/opencode-oob-bridge/issues/41)) ([8b0eef8](https://github.com/mrmm-labs/opencode-oob-bridge/commit/8b0eef8199d32ace751ed1d217e37aa7b2f134f8))

## [0.13.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.13.0...v0.13.1) (2026-11-21)


### Bug Fixes

* register the RPC from every plugin instance, own the bridge per process ([#39](https://github.com/mrmm-labs/opencode-oob-bridge/issues/39)) ([a01cc9a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a01cc9ae743b9c3abdd06b2d70f6028872c0803f))

## [0.13.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.12.1...v0.13.0) (2026-11-21)


### Features

* run the bridge once in the server, pilot it from the TUI ([#37](https://github.com/mrmm-labs/opencode-oob-bridge/issues/37)) ([d4ede04](https://github.com/mrmm-labs/opencode-oob-bridge/commit/d4ede04454c23cf2221db8c40a66815b955869e5))

## [0.12.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.12.0...v0.12.1) (2026-11-20)


### Bug Fixes

* **telegram:** keep the topic name plain, show the watch state on the card's first line ([#34](https://github.com/mrmm-labs/opencode-oob-bridge/issues/34)) ([55287f3](https://github.com/mrmm-labs/opencode-oob-bridge/commit/55287f36cddbb8a823858116830959c2b1f881da))

## [0.12.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.11.0...v0.12.0) (2026-11-20)


### Features

* **telegram:** reaction acks, watch state in the topic, photo and document upload ([#32](https://github.com/mrmm-labs/opencode-oob-bridge/issues/32)) ([379b410](https://github.com/mrmm-labs/opencode-oob-bridge/commit/379b410bc4cc8558633a023f26968c6835570f6a))

## [0.11.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.10.0...v0.11.0) (2026-11-20)


### Features

* /oob-&lt;sub&gt; slash entries; fix: suite hang under CPU load ([#30](https://github.com/mrmm-labs/opencode-oob-bridge/issues/30)) ([b2996dd](https://github.com/mrmm-labs/opencode-oob-bridge/commit/b2996dd5a4576d2381e724f3d6d35357bb5e547c))

## [0.10.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.9.0...v0.10.0) (2026-11-20)


### Features

* one registry of /oob sub-commands, with a searchable picker ([#28](https://github.com/mrmm-labs/opencode-oob-bridge/issues/28)) ([8f15959](https://github.com/mrmm-labs/opencode-oob-bridge/commit/8f1595925b381f92906e0ce3f0cb2ee4478fd941))

## [0.9.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.8.0...v0.9.0) (2026-11-20)


### Features

* sidebar section at the top with rows, dropdowns and a compact mode ([#26](https://github.com/mrmm-labs/opencode-oob-bridge/issues/26)) ([bc79d4a](https://github.com/mrmm-labs/opencode-oob-bridge/commit/bc79d4ad61364c664d95b065199e5387aa9d9067))

## [0.8.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.7.1...v0.8.0) (2026-11-20)


### Features

* steer delivery, faster streaming, token backoff and a sidebar block ([#24](https://github.com/mrmm-labs/opencode-oob-bridge/issues/24)) ([ec58d63](https://github.com/mrmm-labs/opencode-oob-bridge/commit/ec58d6305613e035650af555e2180c75e9163367))

## [0.7.1](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.7.0...v0.7.1) (2026-11-20)


### Bug Fixes

* chat replies are not cut by the prompt preview limit ([#22](https://github.com/mrmm-labs/opencode-oob-bridge/issues/22)) ([ad8e237](https://github.com/mrmm-labs/opencode-oob-bridge/commit/ad8e2373253c3ddcab7f669ff626ff0a69d0591e))

## [0.7.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.6.0...v0.7.0) (2026-11-20)


### Features

* chat with a session from its Telegram topic, with live streaming ([#19](https://github.com/mrmm-labs/opencode-oob-bridge/issues/19)) ([4ae0579](https://github.com/mrmm-labs/opencode-oob-bridge/commit/4ae057985ff5d0d6e441e5780c1d9ecea293ae41))
* start sessions and run slash commands from Telegram ([#20](https://github.com/mrmm-labs/opencode-oob-bridge/issues/20)) ([a77d884](https://github.com/mrmm-labs/opencode-oob-bridge/commit/a77d8840ee36e2e972159aad17603b6fe2099246))

## [0.6.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.5.0...v0.6.0) (2026-11-20)


### Features

* Telegram free-text answers, group pairing, status card, icons and richer messages ([#17](https://github.com/mrmm-labs/opencode-oob-bridge/issues/17)) ([055fc68](https://github.com/mrmm-labs/opencode-oob-bridge/commit/055fc68c6631eb3db61c27be3d2994b5510f163c))

## [0.5.0](https://github.com/mrmm-labs/opencode-oob-bridge/compare/v0.4.0...v0.5.0) (2026-11-19)


### Features

* connectors, Telegram, TUI settings menu and OpenTelemetry ([#15](https://github.com/mrmm-labs/opencode-oob-bridge/issues/15)) ([13d762c](https://github.com/mrmm-labs/opencode-oob-bridge/commit/13d762c818a8ea087955500b777f223bf741b69e))

## [0.4.0](https://github.com/mrmm-labs/opencode-ntfy-bridge/compare/v0.3.0...v0.4.0) (2026-11-19)


### ⚠ BREAKING CHANGES

* rename to opencode-oob-bridge ([#13](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/13))

### Features

* rename to opencode-oob-bridge ([#13](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/13)) ([235acea](https://github.com/mrmm-labs/opencode-ntfy-bridge/commit/235acea8bd11b823aeb4134e703e6f9d9a3bc246))

## [0.3.0](https://github.com/mrmm-labs/opencode-ntfy-bridge/compare/v0.2.2...v0.3.0) (2026-11-19)


### Features

* configurable push formats with per-use-case profiles ([#11](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/11)) ([583b5bf](https://github.com/mrmm-labs/opencode-ntfy-bridge/commit/583b5bf4ccd06ef84547b4b020d4a80b0031e8c5))

## [0.2.2](https://github.com/mrmm-labs/opencode-ntfy-bridge/compare/v0.2.1...v0.2.2) (2026-11-19)


### Bug Fixes

* register /ntfy in the global keymap mode ([#9](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/9)) ([10db9b2](https://github.com/mrmm-labs/opencode-ntfy-bridge/commit/10db9b2f7917cdf16c4f8e6159deba49abe62314))

## [0.2.1](https://github.com/mrmm-labs/opencode-ntfy-bridge/compare/v0.2.0...v0.2.1) (2026-11-19)


### Bug Fixes

* register /ntfy before setup awaits ([#7](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/7)) ([ddf3a7a](https://github.com/mrmm-labs/opencode-ntfy-bridge/commit/ddf3a7a4331f8cbc27b2c9a10a410c31436d58c1))

## [0.2.0](https://github.com/mrmm-labs/opencode-ntfy-bridge/compare/v0.1.0...v0.2.0) (2026-11-19)


### Features

* buttons on auth-protected servers and readable question pushes ([#5](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/5)) ([a9e064d](https://github.com/mrmm-labs/opencode-ntfy-bridge/commit/a9e064d0247ac38953c6c68c505148eb09007348))

## 0.1.0 (2026-11-18)


### Features

* ntfy bridge for OpenCode 2 questions and permission prompts ([#1](https://github.com/mrmm-labs/opencode-ntfy-bridge/issues/1)) ([601eb4a](https://github.com/mrmm-labs/opencode-ntfy-bridge/commit/601eb4acee67bf7d7bb28a7e924a101c708ab3e3))
