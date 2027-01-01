## MODIFIED Requirements

### Requirement: A pinned status card is the first message of a topic

The first message of a session's topic SHALL be a status card, pinned without a sound. After the first line it SHALL show the session title, agent and model, project, short session id, the stuck warning, how it is watched, and last activity. `surfaces.status_card.fields` of the button settings SHALL choose which of these lines are shown and in which order; the first line SHALL always be shown and stay first. `statusCard: false` SHALL turn the card off, and `notify.finished: true` SHALL bring back one message per finished turn.

#### Scenario: Card created

- **WHEN** a topic is created
- **THEN** its first message is the card and it is pinned silently

#### Scenario: Card off

- **WHEN** `statusCard` is false
- **THEN** no card is posted

#### Scenario: Chosen lines

- **WHEN** `fields` is `["time", "title"]`
- **THEN** the card has the first line, the last activity and the title, in that order, and no other line

#### Scenario: Unknown line

- **WHEN** `fields` holds a name that is not in the list
- **THEN** the button file is refused and the error lists the names

## ADDED Requirements

### Requirement: The card's buttons come from the button settings

The status card SHALL show the rows of `surfaces.status_card`, leaving out each button whose conditions do not hold and each row that is then empty. The card SHALL be edited when its buttons change and its text does not. By default the rows SHALL be Interrupt (chat on and working), QA and Update (chat on), Stop chat (chat on), and the app button when the app is set up.

#### Scenario: Default, idle with chat on

- **WHEN** there is no button file, chat is on and the session is idle
- **THEN** the card has QA and Update, Stop chat, and the app button when the app is set up

#### Scenario: Only the buttons changed

- **WHEN** a button is added in the settings and the text of the card stays the same
- **THEN** the card is edited and shows the button
