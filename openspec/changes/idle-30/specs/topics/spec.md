## ADDED Requirements

### Requirement: The quiet time before an automatic close is 30 minutes

The bridge SHALL close the topic of a session only after 30 minutes with no event of it, unless `topics.closeIdleMinutes` sets another whole number of minutes from 1 to 1440. A value outside that range SHALL be refused when the config is read. The 10-minute hold after a reopen SHALL stay whatever the setting is.

#### Scenario: Default

- **WHEN** the session has been quiet for 29 minutes and `topics.closeIdleMinutes` is not set
- **THEN** its topic is still open, and it is closed once 30 minutes have passed

#### Scenario: Set shorter

- **WHEN** `topics.closeIdleMinutes` is 5 and the session has been quiet for 6 minutes
- **THEN** its topic is closed

### Requirement: A closed topic gets no app message

The bridge SHALL NOT post, edit or pin the app message in a topic that is closed, and SHALL NOT log `topic_pin` for it. The message is looked at again once the topic is reopened.

#### Scenario: Start with a closed topic

- **WHEN** the bridge starts and a bound topic is closed
- **THEN** no message is posted or edited and nothing is pinned in it
