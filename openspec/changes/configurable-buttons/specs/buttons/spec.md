## ADDED Requirements

### Requirement: One versioned file declares the buttons

The bridge SHALL read button settings from `oob-buttons.jsonc` in the directory of its config file. The file SHALL have `version: 1`, MAY declare actions, and MAY place them on the surfaces `status_card`, `turn_card`, `app_session` and `command_list`. A surface or key that is left out SHALL keep its default, and an action with the id of a default action SHALL replace it.

#### Scenario: No file

- **WHEN** there is no button file
- **THEN** every surface has the buttons, labels, order and conditions it had before this change

#### Scenario: One surface

- **WHEN** the file only sets `surfaces.turn_card`
- **THEN** the turn card follows it and the other surfaces keep their defaults

### Requirement: A wrong file is refused as a whole

An unknown version, key or value, an id that is not declared, and a value over its limit SHALL refuse the whole file. The error SHALL name the path and the rule, and SHALL repeat no prompt text, argument or link.

#### Scenario: Unknown key

- **WHEN** an action has the key `lable`
- **THEN** the file is refused and the error names that action and that key

#### Scenario: Newer version

- **WHEN** the file says `version: 2`
- **THEN** the file is refused and the error says which version this bridge reads

### Requirement: The action types are a closed set

An action SHALL be one of `prompt`, `command`, `open` and `control`, with only the options of its type. `command` SHALL accept only the listed commands, and `agent` SHALL take no argument. `open` SHALL accept the app or an `https` address without credentials in it. There SHALL be no type that runs a program on the machine.

#### Scenario: Prompt

- **WHEN** the owner taps a `prompt` action on a card with chat on
- **THEN** its text is sent to that session once and the tap is answered

#### Scenario: Command with an option

- **WHEN** the owner taps a `command` action for `afk` with `args` set to `2h`
- **THEN** the bridge does what `/afk 2h` does

#### Scenario: Shell

- **WHEN** the file has an action of type `shell`
- **THEN** the file is refused and the error lists the four types

#### Scenario: Link

- **WHEN** an `open` action has an `http` address
- **THEN** the file is refused

### Requirement: A button cannot approve, answer or turn on chat

No settings SHALL make a button decide a permission or an approval, answer a question, or turn chat on. On a chat card, an action that sends the session a message SHALL be shown and run only while chat is on. Every action SHALL pass the `chat.deny` check of the command or control it runs.

#### Scenario: Chat command

- **WHEN** the file has a `command` action for `chat`, `pick` or `reply`
- **THEN** the file is refused

#### Scenario: Open question

- **WHEN** a session waits on a question and the owner taps a `prompt` action
- **THEN** the question stays unanswered

#### Scenario: Chat went off

- **WHEN** chat is off and the owner taps a `prompt` action on an old card
- **THEN** nothing is sent and the bot says chat is off

### Requirement: Only the paired owner can tap

The bridge SHALL run a card button, a choice or a confirmation only for the paired owner. When the sender is another person, or the owner is not known, it SHALL run nothing and say why. A link has no tap to check: it SHALL carry nothing of the session.

#### Scenario: Another member

- **WHEN** another member of a paired group taps QA
- **THEN** nothing is sent to the session and that person is told only the owner can use the buttons

#### Scenario: Owner not known

- **WHEN** the group was paired without a known owner and someone taps a button
- **THEN** nothing runs, and the answer says to pair again and that `/chat off` can be typed

### Requirement: An old card never runs a different action

A button SHALL carry the id of its action and a fingerprint of what the action does, within the limit of the channel. A tap SHALL run only when the action still exists with that fingerprint and its conditions hold. Otherwise it SHALL run nothing and say why, and the old buttons SHALL be replaced or removed. A change of label or icon SHALL NOT make a button stale. Buttons posted before this change SHALL keep doing what they did, whatever the settings say.

#### Scenario: The text changed

- **WHEN** a card shows an action, the prompt text of that action is changed, and the owner taps the old card
- **THEN** neither text is sent and the bot says the button is from older settings

#### Scenario: The label changed

- **WHEN** only the label of an action is changed and the owner taps the old card
- **THEN** the action runs

#### Scenario: The action is gone

- **WHEN** the action was removed and the owner taps the old card
- **THEN** nothing runs and the bot says the button is from older settings

#### Scenario: Longest id

- **WHEN** an action has the longest id allowed
- **THEN** its callback data is at most 64 bytes

#### Scenario: Card from before this change

- **WHEN** a card from an earlier release has a QA button and the settings replace `qa`
- **THEN** a tap on it does what `/qa` does

### Requirement: An action can ask first

An action with `ask` SHALL show its 2 to 8 fixed choices and run with the value of the one picked. An action with `confirm` SHALL ask yes or no. Nothing SHALL run before the answer, the question SHALL expire, and the action SHALL be checked again when the answer comes. Interrupt and undo SHALL always ask.

#### Scenario: A choice

- **WHEN** the owner taps an action with `ask` and picks the second choice
- **THEN** the action runs once with the value of the second choice

#### Scenario: Settings changed while it asked

- **WHEN** the action is changed between the tap and the pick
- **THEN** nothing runs and the bot says the button is from older settings

#### Scenario: Interrupt without a question

- **WHEN** an action for `interrupt` has `confirm: false`
- **THEN** a tap still asks before it interrupts

### Requirement: Stop chat cannot be configured away

While chat is on, the status card SHALL have the Stop chat button. When the rows leave it out it SHALL be added as the last row. Settings SHALL be able to change only its label, icon and place.

#### Scenario: Left out

- **WHEN** the rows of the status card do not hold `stop_chat` and chat is on
- **THEN** the card has Stop chat as its last row

#### Scenario: Redefined

- **WHEN** the file declares `stop_chat` as a `prompt`
- **THEN** the file is refused

### Requirement: A change applies without a restart and an error changes nothing

The bridge SHALL notice a saved change within about 10 seconds and use it without a restart. When the file is refused or cannot be read, the bridge SHALL keep the last good settings, also over a restart, and SHALL keep running. It SHALL tell the chat once for each broken content, and once when a change was applied. With no last good settings it SHALL use the defaults.

#### Scenario: Good change

- **WHEN** a valid change is saved
- **THEN** the status cards of sessions with chat on show it without a restart, within the edit limits of the card

#### Scenario: Broken change

- **WHEN** a change with an error is saved
- **THEN** the buttons stay as they were, one message names the error, and messages, questions and permissions work as before

#### Scenario: Restart with a broken file

- **WHEN** the bridge starts with a refused file and has last good settings
- **THEN** it uses the last good settings and says so

#### Scenario: File removed

- **WHEN** the file is deleted
- **THEN** the defaults apply

### Requirement: The format does not depend on a channel

The format SHALL hold no term, limit or markup of one channel. The repository SHALL hold its schema, its rules and example files with the expected result of each, and the bridge's tests SHALL run on those examples.

#### Scenario: Another program

- **WHEN** another program reads a valid example file
- **THEN** the schema and the rules are enough to draw its surfaces without the bridge's code
