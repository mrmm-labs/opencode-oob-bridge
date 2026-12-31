## Why

With `transport: "sb"` and `permissions.remote: "off"` the notice "Needs permission: shell" is sent the moment OpenCode asks. OpenCode approves many of these requests by itself right after, and nothing takes the notice back: it stays in the chat and asks for something that is already done.

## What Changes

- The notice waits one second. When the reply to the request comes first, it is never sent.
- A request that still waits after that second is announced as before, also when its turn ended in the meantime.
- When the bridge stops within that second, it sends the notice before it stops, and waits at most two seconds for it to be handed over.
- When the session of the request is deleted, the notice is dropped: nobody can answer it any more.

The bridge still never answers a permission here.

## How long

81 permission requests recorded on one machine, from the event that asks to the event that replies: 80 took 4 to 45 ms (median 12, 90th percentile 15), one took over 16 minutes. No person answers in 45 ms, so those 80 were not answered by one. One second is about twenty times the slowest of them.

## Out of scope

A notice that was sent and is answered at the Mac later stays in the chat: a notice cannot be edited.

## Impact

- `src/sb.ts` only. `transport: "direct"` edits its message when the request is answered, and stays as it is.
