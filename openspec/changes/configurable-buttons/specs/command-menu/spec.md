## ADDED Requirements

### Requirement: The command list can be set

`surfaces.command_list` of the button settings SHALL set which commands are registered and in which order, and SHALL be able to add actions. An added action SHALL be registered under its id with its label as the description, SHALL be named by `/help`, and SHALL follow the rules of the session commands. A built-in command that is left out SHALL still work when typed. Without this setting the list SHALL stay in its built-in order.

#### Scenario: Order and an added action

- **WHEN** the items are `status`, `tests` and `stop`, and `tests` is a `prompt` action
- **THEN** those three are registered in that order, and `/tests` in a session's topic with chat on sends its text

#### Scenario: Left out

- **WHEN** `undo` is not in the items
- **THEN** it is not in the registered list, and `/undo` still works when typed

#### Scenario: In General

- **WHEN** `/tests` is sent in General
- **THEN** nothing is sent to any session and the bot says it acts on a session

#### Scenario: Reload

- **WHEN** the items change while the bridge runs
- **THEN** the new list is registered without a restart

### Requirement: An action cannot take the name of another command

An action id that is also the name or alias of a command SHALL be refused, unless the action runs that command or the control of that name.

#### Scenario: Taken name

- **WHEN** an action with the id `model` is a `prompt`
- **THEN** the button file is refused and the error says the name is a command
