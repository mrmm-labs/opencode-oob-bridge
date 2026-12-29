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

### Requirement: The daily digest goes out through the core

Under `sb`, the daily digest SHALL be sent through the core to the place where no session is. Its period SHALL count as covered only after the core took it; until then the bridge SHALL try again.

#### Scenario: The core does not take the digest

- **WHEN** the digest is due and the core refuses it or cannot be reached
- **THEN** the period stays open, and the next try sends the digest once (`src/sb-parity.test.ts`)

### Requirement: A failed turn is told

Under `sb`, a turn that failed SHALL be told in the session's topic when the session's chat is on, also when it changed no file and gave no text. It SHALL sound unless quiet hours hold failures back.

#### Scenario: A short turn fails without text

- **WHEN** a turn of a session with chat on fails before it said anything
- **THEN** one notice with sound names the session and the failure (`src/sb-parity.test.ts`)

#### Scenario: Quiet hours

- **WHEN** a turn fails in quiet hours
- **THEN** the notice sounds only when failures are on the list of what breaks through (`src/sb-parity.test.ts`)

### Requirement: A permission that cannot be answered shows no button

Under `sb` with `permissions.remote` `off`, a permission SHALL be told as a notice with sound that names the action, the reason and the resources, and SHALL carry no button.

#### Scenario: Remote permissions are off

- **WHEN** a session with chat on asks for a permission and `permissions.remote` is `off`
- **THEN** one notice says to answer at the Mac, and no answer from the chat reaches OpenCode (`src/sb.test.ts`)

### Requirement: What the bridge cannot do is said

Under `sb`, a command, message or answer from the chat that the bridge does not carry out SHALL be reported to the core with a reason the sender can read. The refusal of a command without a session SHALL be its `local.opencode.command.reply`, with the reason as text. No path SHALL end without either an effect or a reason.

#### Scenario: A message for a session that is gone

- **WHEN** a message arrives for a session the host no longer has
- **THEN** the core receives a refusal that names the reason (`src/sb-machines.test.ts`)

#### Scenario: A new path without a reason

- **WHEN** a handler for an event from the core returns neither an effect nor a reason
- **THEN** the check in CI fails and names the handler (`src/sb-refusal.test.ts`)

### Requirement: One bridge for one core

When the core refuses the bridge because another bridge already serves it, the bridge SHALL show the core's reason in its status and SHALL NOT start a direct channel. The bridge SHALL publish, set the chat state, read and acknowledge from one process for as long as it runs, because the core tells bridges apart by their process. It SHALL be accepted again after a restart, once the old process has ended.

#### Scenario: A second bridge

- **WHEN** the core refuses the connection because another bridge is connected
- **THEN** `/oob status` shows that reason and no connector starts (`src/sb-machines.test.ts`)

#### Scenario: The same bridge after a restart

- **WHEN** the bridge restarts and connects to the same core
- **THEN** it is accepted and serves its sessions (`src/sb-machines.test.ts`)

### Requirement: A question is answered with chat off, a permission is only denied

Under `sb`, a question of a session with chat off SHALL be offered and answered in the chat under the same rules as with chat on, as in direct mode. A permission of such a session SHALL NOT be allowed from the chat; it can be denied where `permissions.remote` is not `off`. A session that `chat.deny` or the rules leave out SHALL NOT be answered from the chat, and a message to a session with chat off SHALL still be refused.

#### Scenario: A question with chat off

- **WHEN** a session with chat off asks a question that the chat shows whole and the operator answers it there
- **THEN** the host gets the answer, also of a question with several fields (`src/sb.test.ts`, `src/sb-forms.test.ts`)

#### Scenario: A permission with chat off

- **WHEN** a session with chat off asks for a permission
- **THEN** `once` and `always` are refused, and `reject` reaches the host (`src/sb.test.ts`, `src/sb-refusal.test.ts`)

### Requirement: A question with several fields is asked in the chat step by step

Under `sb`, with a core that carries `if_whole`, the bridge SHALL ask a form with several fields as one question after another. Each step SHALL have its own id, SHALL say which step it is and how many there are, and SHALL follow every rule of a single question. The host SHALL get one answer, after the last step, with a value for every field. A step SHALL be kept with its form, and SHALL NOT be recognised by the shape of its id.

#### Scenario: Three fields

- **WHEN** a form has three fields and each step is answered
- **THEN** three questions are published one after the other and the host is called once with three values (`src/sb-forms.test.ts`)

#### Scenario: Answered at the terminal in between

- **WHEN** the form is answered or cancelled at the terminal after the first step
- **THEN** the open step is closed, no further step is published, and the host gets no answer from the chat (`src/sb-forms.test.ts`)

#### Scenario: A restart in between

- **WHEN** the bridge restarts after the first step
- **THEN** the first value is kept and the open step can still be answered (`src/sb-forms.test.ts`)

#### Scenario: A late answer to an earlier step

- **WHEN** an answer arrives for a step that is already answered
- **THEN** it changes nothing: the host is not called and no step is published again; the core drops such an answer without a message (`src/sb-forms.test.ts`)

#### Scenario: One field cannot be shown

- **WHEN** one field of the form is masked, too long, holds a character that cannot be seen, or is of a kind the bridge cannot show
- **THEN** no step is published and the question names the reason, as for a single question (`src/sb-forms.test.ts`)

### Requirement: Several choices are typed as numbers

Under `sb`, a field that takes several choices SHALL be shown as a numbered list without buttons, with the words that say how to answer. The answer SHALL be numbers with commas between them. An answer with a number that is not in the list SHALL choose nothing. Because the core closes a question at its first answer, the bridge SHALL then ask the same step again under a new id and say what did not fit. Own text SHALL count only where the field allows it.

#### Scenario: Two of four

- **WHEN** the answer is `1,3`
- **THEN** the host gets the first and the third option (`src/sb-forms.test.ts`)

#### Scenario: A number outside the list

- **WHEN** a list has four options and the answer is `1,9`
- **THEN** the host is not called, the step is asked again under a new id with the reason, and `1,3` to the new one is accepted while an answer to the old id changes nothing (`src/sb-forms.test.ts`)

### Requirement: A machine without a terminal does not wait for one

The bridge SHALL read `sb.unattended`, `false` when absent. When it is `true`, a question the chat cannot carry SHALL be closed at the host and the session SHALL be told the reason, so that the agent can ask in another way. A permission the chat cannot carry SHALL be rejected with the reason, and SHALL NOT be allowed.

#### Scenario: A question too long for the chat

- **WHEN** `sb.unattended` is `true` and a question does not fit the chat
- **THEN** the form is closed, the session gets the reason, and the chat gets one line about it (`src/sb-forms.test.ts`)

#### Scenario: A later step that never reached the chat

- **WHEN** `sb.unattended` is `true` and a step after the first has no answer 12 hours after it was published, for example because the core withheld it
- **THEN** the form is closed at the host and the session gets the reason; a restart does not start the 12 hours again (`src/sb-forms.test.ts`)

#### Scenario: A permission that cannot be shown whole

- **WHEN** `sb.unattended` is `true` and a permission cannot be shown whole
- **THEN** it is rejected with the reason (`src/sb-forms.test.ts`)

#### Scenario: Not set

- **WHEN** `sb.unattended` is absent
- **THEN** the question waits at the terminal as before (`src/sb-forms.test.ts`)

### Requirement: No operation goes around the core

Under `sb`, the bridge SHALL NOT call a chat service itself. A feature of direct mode SHALL have a row in the parity table that names its test under `sb`, or the reason why it is limited.

#### Scenario: A call to a chat service

- **WHEN** every feature of the parity table runs under `sb` and calls to chat services are recorded
- **THEN** there is none (`src/sb-parity.test.ts`)

#### Scenario: A new direct feature without a row

- **WHEN** a command or event is added to direct mode and has no row
- **THEN** the check in CI fails and names it (`src/sb-parity.test.ts`)

### Requirement: One command runs a feature the way an operator uses it

The parity table SHALL also be the feature list: each row SHALL name how an operator reaches the feature, its source files and its full-path run. `pnpm run verify <feature>`, or `changed` for every touched feature, SHALL run it through the real host program, this bridge, the core and the chat plugin. Only the model and the chat service MAY be stand-ins, and the output SHALL name them.

#### Scenario: The output can be shown in public

- **WHEN** a run ends
- **THEN** the output names the commit of this repository, each feature and its result, and holds no path, address, token or name from another repository (`src/ci/verify.test.ts`)

#### Scenario: The core is not there

- **WHEN** the command runs without the core or the chat plugin, a run is skipped, or changed files are not committed
- **THEN** it fails with the reason and prints no passed run (`src/ci/verify.test.ts`)

### Requirement: A touched feature without a run fails CI

A pull request SHALL show a passed run of every feature it touches, made on its head commit. CI SHALL fail otherwise.

#### Scenario: A touched feature without a run

- **WHEN** a pull request changes a file of a feature and its description has no passed run of that feature for the head commit
- **THEN** CI fails and names the feature (`src/ci/verify.test.ts`)

#### Scenario: A run of an older commit

- **WHEN** the description holds a passed run and a commit is added afterwards
- **THEN** CI fails until the run is repeated (`src/ci/verify.test.ts`)

#### Scenario: A file without a feature

- **WHEN** a source file is changed that no row names
- **THEN** CI fails and names the file (`src/ci/verify.test.ts`)

### Requirement: `redact` covers what a session asks

Under `sb` the bridge SHALL apply `redact` to a question and a permission as `direct` does, and SHALL offer no
answer from the chat for one it does not show whole.

#### Scenario: Titles only

- **WHEN** `redact` is `title` and a session asks a question or a permission
- **THEN** no question text, option, form title or tool input is sent, and nothing answers it from the chat
  (`sb-forms.test.ts`, "sends no detail with `title`, to any core")
