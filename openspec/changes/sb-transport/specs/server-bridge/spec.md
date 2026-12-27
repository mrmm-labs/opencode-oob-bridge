## ADDED Requirements

### Requirement: The bridge has a transport

The bridge SHALL read `transport`: `direct` when absent, or `sb` with an absolute `sb.module` and `sb.socketDir`. Any other value, or `sb` without them, SHALL stop the start with a message, and SHALL NOT fall back to the other transport. Under `sb` it SHALL start no connector and no approval service, and SHALL publish what a session asks and answers to the core, and run the commands the core sends against the host.

#### Scenario: Absent

- **WHEN** `transport` is not set
- **THEN** the bridge behaves as before and loads no module

#### Scenario: Unknown name

- **WHEN** `transport` is `nats`
- **THEN** the configuration is refused

#### Scenario: A question under sb

- **WHEN** a session asks a question and `transport` is `sb`
- **THEN** one asked event is published under the form id, and the answer, from a chat or the TUI, is reported once

#### Scenario: A permission answer

- **WHEN** the core sends an answer to a permission and `permissions.remote` is `off`
- **THEN** the host is not called and the answer is refused

### Requirement: An answer goes where its command was typed

Under `sb`, the answer to a command SHALL carry the place the command came from. A command typed in General SHALL be answered in General, including each later step of its menu and an answer to a typed follow-up. A command typed in a session's topic SHALL be answered in that topic.

#### Scenario: A command typed in General

- **WHEN** the core sends a command with the place `general`
- **THEN** every reply to it carries the place `general`, menu steps included (`src/sb-commands.test.ts`)

#### Scenario: A core that does not know the place

- **WHEN** the core does not say that it accepts the place
- **THEN** the bridge sends the reply without it, and the reply is not lost (`src/sb-commands.test.ts`)

### Requirement: A command without a session is answered for this machine only

Under `sb`, several machines can receive the same command. The bridge SHALL answer it from its own sessions only, and SHALL NOT claim to speak for another machine. `resume`, `digest` and `night` SHALL be answered like the other commands without a session, or refused with a reason when this transport does not carry them. A command that arrives twice under one id SHALL take effect once.

#### Scenario: Two machines receive the same command

- **WHEN** two bridges with different sessions each receive `sessions`
- **THEN** each answers once, with its own sessions only (`src/sb-machines.test.ts`)

#### Scenario: A command this transport does not carry

- **WHEN** `night` arrives and the bridge cannot do it under `sb`
- **THEN** the reply says so and gives the reason; it is not dropped (`src/sb-machines.test.ts`)

#### Scenario: The same command is delivered again

- **WHEN** a command with an id the bridge already carried out arrives again
- **THEN** the host is not called a second time (`src/sb-machines.test.ts`)

### Requirement: What the bridge cannot do is said

Under `sb`, a command, message or answer from the chat that the bridge does not carry out SHALL be reported to the core with a reason the sender can read. No path SHALL end without either an effect or a reason.

#### Scenario: A message for a session that is gone

- **WHEN** a message arrives for a session the host no longer has
- **THEN** the core receives a refusal that names the reason (`src/sb-machines.test.ts`)

#### Scenario: A new path without a reason

- **WHEN** a handler for an event from the core returns neither an effect nor a reason
- **THEN** the check in CI fails and names the handler (`src/sb-refusal.test.ts`)

### Requirement: One bridge for one core

When the core refuses the bridge because another bridge already serves it, the bridge SHALL show the core's reason in its status and SHALL NOT start a direct channel. The same bridge SHALL be able to connect again after a restart.

#### Scenario: A second bridge

- **WHEN** the core refuses the connection because another bridge is connected
- **THEN** `/oob status` shows that reason and no connector starts (`src/sb-machines.test.ts`)

#### Scenario: The same bridge after a restart

- **WHEN** the bridge restarts and connects to the same core
- **THEN** it is accepted and serves its sessions (`src/sb-machines.test.ts`)
