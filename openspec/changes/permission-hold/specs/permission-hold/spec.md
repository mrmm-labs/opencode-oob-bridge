## ADDED Requirements

### Requirement: Only a permission that waits for a person is told

The bridge SHALL hold a permission request for 15 seconds before any transport learns of it, and SHALL tell it only when it is still open then. It SHALL never answer the request.

#### Scenario: Answered during the hold

- **WHEN** the reply to a request comes within the 15 seconds, or while OpenCode is asked whether it is open
- **THEN** no message is sent and nothing of the request is kept
- **TEST** `src/permhold.test.ts`: never tells a request answered 10 s later, and keeps nothing of it; does not tell a request answered while OpenCode is asked about it. `src/server.test.ts`: is told when it waits, and not when it is answered at once; is held with transport sb too

#### Scenario: It waits for a person

- **WHEN** OpenCode still lists the request as open after the 15 seconds
- **THEN** it is told once
- **TEST** `src/permhold.test.ts`: tells once a request that still waits, and only after the hold

#### Scenario: Withdrawn without a reply

- **WHEN** OpenCode no longer lists the request after the 15 seconds
- **THEN** it is not told
- **TEST** `src/permhold.test.ts`: does not tell a request OpenCode no longer holds, though no reply was seen

#### Scenario: OpenCode cannot say

- **WHEN** the question whether the request is open fails, is not supported, or has no answer after 8 seconds
- **THEN** the request is told
- **TEST** `src/permhold.test.ts`: tells when OpenCode cannot say: unknown, an error, or no answer

#### Scenario: The bridge restarts during the hold

- **WHEN** the bridge stops while a request is held, and starts again
- **THEN** the request is held again and told when it is still open
- **TEST** `src/permhold.test.ts`: tells after a restart what was still held, and not what was answered meanwhile. `src/server.test.ts`: is told after a restart during the hold
