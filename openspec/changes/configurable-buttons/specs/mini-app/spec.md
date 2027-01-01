## ADDED Requirements

### Requirement: The action rows of the session screen come from the button settings

The session screen SHALL show the rows of `surfaces.app_session`: the first always visible, the others under Controls. Without settings the rows SHALL be QA, Update, Stop and Resume, and Undo, Compact and Continue, each shown when it is shown today. The watch, chat, model and agent controls SHALL stay as they are.

#### Scenario: No settings

- **WHEN** there is no button file
- **THEN** the session screen has the buttons it had before this change, and Stop, Undo and Resume ask first

### Requirement: The bridge decides what an app button does

The bridge SHALL decide which buttons the session screen shows, and SHALL send their id, fingerprint, label, icon and choices but no prompt text. A tap SHALL go to the existing action endpoint with the operator's credentials, and SHALL be checked as a tap on a card is. An action that asks first and comes without the answer SHALL be refused.

#### Scenario: Added prompt

- **WHEN** a `prompt` action is in the rows and the operator taps it
- **THEN** its text is sent to the session once and the answer of the bridge is shown

#### Scenario: Page from before a change

- **WHEN** the page still shows an action whose text was changed since, and the operator taps it
- **THEN** nothing is sent, the page says the button is from older settings, and it loads the new rows

#### Scenario: No credentials

- **WHEN** a button action is sent without credentials
- **THEN** it is refused with 401 and nothing is sent to the session
