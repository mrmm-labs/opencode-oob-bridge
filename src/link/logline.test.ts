import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { levelOf } from "./logline.ts"

describe("the level of an event", () => {
  for (const [level, events] of [
    ["error", ["probe_failed", "config_error", "unhandled_rejection"]],
    [
      "warn",
      ["config_warning", "link_refused", "link_waiting", "stuck_session"],
    ],
    ["info", ["started", "failed_over", "error_cleared", "telegram_inbound"]],
  ] as const)
    it(`is ${level} for ${events.join(", ")}`, () => {
      for (const e of events) assert.equal(levelOf(e), level, e)
    })
})
