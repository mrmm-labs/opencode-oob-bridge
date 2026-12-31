## ADDED Requirements

### Requirement: Each agent has a stable role icon

The bridge SHALL derive the icon of a subagent from its agent name alone, and SHALL let `cards.icons` override it by agent name or role.

#### Scenario: A known role

- **WHEN** a subagent runs as `reviewer-security`
- **THEN** its icon is 👮 and not the one of a plain reviewer
- **TEST** `src/subcards.test.ts`: has one icon for each role, whatever the agent is called exactly

#### Scenario: An unknown role

- **WHEN** the agent name matches no role
- **THEN** the icon depends on the name only, so it is the same after a restart
- **TEST** `src/subcards.test.ts`: gives an unknown role an icon that depends on its name only

#### Scenario: An override

- **WHEN** `cards.icons` holds an icon for the agent name or its role
- **THEN** that icon is used, the exact name first
- **AND** a value that is not one emoji, or is a status mark, is a config error
- **TEST** `src/subcards.test.ts`: takes the icon of the config by exact name first, then by role; `src/config.test.ts`: takes an icon for a role, and refuses what is none

### Requirement: Two subagents of one agent are told apart

The bridge SHALL give the second and later subagent of the same agent in a session a number after the name, and SHALL keep the icon.

#### Scenario: Two explorers

- **WHEN** two `explore` subagents run in one session
- **THEN** their cards start with `🔎 explore: <task>` and `🔎 explore #2: <task>`
- **TEST** `src/subcards.test.ts`: share the icon and differ by number and description

### Requirement: Icon and name lead every message of a subagent

The bridge SHALL put the icon and name first in the card, questions, permission requests and permission notices of a subagent, and SHALL leave those of the session itself unchanged.

#### Scenario: Under sb

- **WHEN** a subagent asks a question or for a permission under `transport: "sb"`
- **THEN** the title, the action or the notice starts with its icon and name
- **TEST** `src/sb-cards.test.ts`: leads a question, a permission and the notice of one with icon and name; leaves what the session itself asks as it was

### Requirement: The card says what the subagent does and how it ended

The card SHALL show one plain line of what the subagent does now, never a tool's input, and SHALL show its outcome in that place once it ended.

#### Scenario: Running, then done

- **WHEN** a subagent starts a shell command, says something and ends
- **THEN** the card reads `Running a command` while it runs, and the last line it said once done
- **AND** no message is added for a step
- **TEST** `src/subcards.test.ts`: is one line while it runs, and gives way to the outcome

#### Scenario: Failed

- **WHEN** the subagent fails
- **THEN** the card holds the first line of the reason, masked
- **TEST** `src/subcards.test.ts`: is the masked reason once it failed

### Requirement: Cards work under sb

Under `transport: "sb"` the bridge SHALL publish the card as a turn of the root session that never ends, while chat is on, no sooner than the gap between two edits.

#### Scenario: One card edited in place

- **WHEN** chat is on and a subagent runs to its end
- **THEN** every publish of its card has the same session and turn and `final: false`
- **TEST** `src/sb-cards.test.ts`: keeps one card per subagent: one turn key of the root, never final; does not edit sooner than the gap, and then shows the latest

#### Scenario: Waiting

- **WHEN** a question of the subagent is open
- **THEN** the card says that it waits, until the question is answered
- **TEST** `src/sb-cards.test.ts`: says that it waits while a question of it is open

#### Scenario: The core does not take the outcome

- **WHEN** a publish of the card fails
- **THEN** it is sent again, a bounded number of times
- **TEST** `src/sb-cards.test.ts`: sends the outcome again when the core did not take it

#### Scenario: Chat or cards off

- **WHEN** chat is off for the session, or `cards` is off
- **THEN** no card is published
- **TEST** `src/sb-cards.test.ts`: has a card of its own for each, and none while chat is off or cards are
