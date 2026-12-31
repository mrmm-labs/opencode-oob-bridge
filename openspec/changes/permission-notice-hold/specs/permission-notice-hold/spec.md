## ADDED Requirements

### Requirement: Only a permission that waits for a person is announced

With `transport: "sb"` and `permissions.remote: "off"` the bridge SHALL hold the notice of a permission for one second and SHALL NOT send it when the request is answered within that time. It SHALL never answer the request.

#### Scenario: OpenCode approves it by itself

- **WHEN** the reply to a request comes within the second
- **THEN** no notice is sent
- **TEST** `src/sb.test.ts`: is not sent when OpenCode approves the request by itself; is not sent when the reply comes while the request is still looked at

#### Scenario: It waits for a person

- **WHEN** a request is open after the second, even when its turn ended or another request was answered
- **THEN** its notice is sent once
- **TEST** `src/sb.test.ts`: is sent once for a request that waits, whatever else is answered or ends

#### Scenario: The bridge stops within the second

- **WHEN** the bridge stops while a notice is held
- **THEN** the notice is sent before it stops, and the stop waits no more than two seconds for it
- **TEST** `src/sb.test.ts`: is sent before the bridge stops, when it stops within the hold; waits at a stop until the notice is handed over, but not for ever

#### Scenario: The session is deleted

- **WHEN** the session that asked, or its root session, is deleted within the second
- **THEN** the notice is not sent
- **TEST** `src/sb.test.ts`: is not sent for a session that is deleted: nobody can answer it
