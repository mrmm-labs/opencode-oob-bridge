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
