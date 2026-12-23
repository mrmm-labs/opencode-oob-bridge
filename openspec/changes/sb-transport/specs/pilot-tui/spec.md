## ADDED Requirements

### Requirement: Status shows the transport's lines

Under `sb`, `/oob status` and the sidebar SHALL show the lines the transport reports: the bridge's queue and the core's router. A core that cannot be read SHALL show as unknown, never as up.

#### Scenario: Status

- **WHEN** `/oob status` runs under `sb`
- **THEN** each transport line is shown as "Transport: <line>"

#### Scenario: Sidebar

- **WHEN** the sidebar is shown under `sb`
- **THEN** a Transport row holds the lines joined by " · "
