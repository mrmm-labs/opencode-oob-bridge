## Why

A topic closed after 2 minutes of quiet closes too soon: a short pause ends it and it is reopened at the next message. Meanwhile the app message is tried in topics that are already closed, which Telegram refuses and the log fills with `topic_pin` failures.

## What Changes

- The quiet time before an automatic close defaults to 30 minutes and is set with `topics.closeIdleMinutes` (whole minutes, 1 to 1440).
- The 10-minute hold after a reopen stays.
- A closed topic gets no app message and no pin attempt; it is looked at again once reopened.

## Impact

- Specs: `topics`
