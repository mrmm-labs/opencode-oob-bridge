## ADDED Requirements

### Requirement: Only the paired owner reaches the station

The bridge SHALL answer `/station` and its buttons only for the paired owner in the paired chat, SHALL ignore a forwarded command, and SHALL NOT hand either to the core.

#### Scenario: Someone else

- **WHEN** another person or chat sends the command or taps a button, or the command is forwarded
- **THEN** no station program is asked to act

### Requirement: The card updates in place

A tap SHALL be passed to the station with the channel and person it came from, and the card SHALL be edited, not sent again.

#### Scenario: Tap

- **WHEN** the owner taps a button
- **THEN** the station gets the code, the result is shown as a notice and the same message is edited

### Requirement: Several stations and an unreachable one

With one station the card SHALL be shown at once, with several a list first. A station that does not answer SHALL be shown as offline since a time, with no control, and no tap SHALL be kept for later.

#### Scenario: Offline

- **WHEN** the station does not answer a tap
- **THEN** the card says offline since, has no control button, and nothing is sent when it returns

### Requirement: The view is free of the chat platform

The view built from the station cards SHALL hold only titles, fields and buttons with short data, so that another channel can draw it.

#### Scenario: Second channel

- **WHEN** a plain-text channel draws the view
- **THEN** it needs nothing from Telegram, and the usage appears once
