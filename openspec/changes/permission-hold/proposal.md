## Why

The chat fills with "needs permission" messages for requests nobody has to answer. An OpenCode TUI set to accept permissions (`session.permissions: "autoaccept"`) answers every request of the sessions it shows, and the bridge tells each one the moment it is asked. With `transport: "sb"` and `permissions.remote: "off"` nothing takes the notice back.

1114 requests answered that way on one machine, from ask to reply:

|                 | idle machine (623) | busy machine (491) |
| --------------- | ------------------ | ------------------ |
| median          | 13 ms              | 18 ms              |
| 95th percentile | 54 ms              | 2.1 s              |
| 99th percentile | 237 ms             | 5.4 s              |
| slowest         | 298 ms             | 9.9 s              |

One more request had no TUI to answer it and waited over 16 minutes: that is the one to tell.

## What Changes

- A permission request is held for 15 seconds, before either transport sees it. Answered in that time, it is never told.
- After the 15 seconds OpenCode is asked which requests the session still has open. One it does not list is not told. When OpenCode cannot say within 8 seconds, the request is told.
- What is held is kept in `held-permissions.json` in the state directory. After a restart of the bridge it is held again for 15 seconds and then told if it still waits.
- A request that really waits is told 15 seconds later than before.

The bridge answers no request here, and no permission rule changes.

## Out of scope

- One message for several requests of a session. `permissions.notify: "digest"` already does that with `transport: "direct"`; with `sb` each request has its own message.
- A setting for the time.

## Impact

`src/permhold.ts` (new) and `src/server.ts`, where the events of OpenCode are handed to both transports.
