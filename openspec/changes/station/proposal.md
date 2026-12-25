## Why

The operator wants to see and control the machine the agents run on from the phone.

## What Changes

- `/station` in the Telegram chat: a card of the machine and the account usage, with buttons, updated in place.
- `channels.telegram.stations`: absolute paths of station programs. Empty means off.
- The bridge only renders. Reading, controls, one-time codes and the audit line belong to the station program.

## Capabilities

### Added Capabilities

- `station-panel`: a chat's view of one or more stations.

## Impact

`src/station.ts` and `src/connectors/telegram-station.ts` (new), `src/connectors/telegram.ts`, `src/connectors/types.ts`, `src/bridge.ts`, `src/commandmenu.ts`, `README.md`, `oob-bridge.example.jsonc`. No new port. Not available with `transport: "sb"`.
