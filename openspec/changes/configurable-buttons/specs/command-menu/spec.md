## ADDED Requirements

### Requirement: The command list can be set

`surfaces.command_list` of the button settings SHALL set which commands are registered and in which order, and SHALL be able to add actions. A name that is a command SHALL stand for that command, and a built-in command that is left out SHALL still work when typed. Without this setting the list SHALL stay in its built-in order.

#### Scenario: Order and an added action

- **WHEN** the items are `status`, `tests` and `stop`, and `tests` is a `prompt` action
- **THEN** those three are registered in that order, and `/tests` in a session's topic with chat on sends its text

#### Scenario: Left out

- **WHEN** `undo` is not in the items
- **THEN** it is not in the registered list, and `/undo` still works when typed

#### Scenario: In General

- **WHEN** `/tests` is sent in General
- **THEN** nothing is sent to any session and the bot says it acts on a session

#### Scenario: Text after it

- **WHEN** `/tests now` is sent in a session's topic
- **THEN** nothing is sent and the bot says it takes no text

#### Scenario: Reload

- **WHEN** the items change while the bridge runs
- **THEN** the new list is registered without a restart

### Requirement: An added action is a session command

An action in the list SHALL be registered under its id with its label as the description, and SHALL be named by `/help`. It SHALL follow the rules of the session commands: who can type a command there can use it, whatever `tap` says.

#### Scenario: Help

- **WHEN** `tests` is in the list and `/help` is sent in a session's topic
- **THEN** the answer names `/tests` with its label

### Requirement: An action cannot take the name of another command

An action id that is also the name or alias of a command SHALL be refused, unless the action runs that command or the control of that name.

#### Scenario: Taken name

- **WHEN** an action with the id `model` is a `prompt`
- **THEN** the button file is refused and the error says the name is a command

### Requirement: A name with a digit is a command only in the list

A text that starts with `/` and a name with a digit SHALL be a command when that name is in the command list, and text for the session when it is not.

#### Scenario: Listed and not listed

- **WHEN** `wipe2` asks first and is in the items, and a member types `/wipe2` and then `/s3 is down`
- **THEN** the first asks, and the second is sent to the session as it is

### Requirement: Interrupt has one name

Only the paired owner SHALL be able to type `/interrupt`. An action with that control and another id SHALL be refused in the command list, and an alias SHALL be resolved before it is checked who may type the command.

#### Scenario: Another name

- **WHEN** the action `halt` has the control `interrupt` and is in the items
- **THEN** the button file is refused and the error names the place of `halt`
