import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { log, setSink } from "./log.ts"

describe("the relay's log line", () => {
  it("has ts, level and svc, and keeps a caller's own field of that name apart", (t) => {
    const lines: Array<Record<string, unknown>> = []
    setSink((l) => lines.push(JSON.parse(l)))
    t.after(() => setSink((l) => void process.stdout.write(l + "\n")))
    log("link_up", { replaced: false })
    log("listen_error", { level: 2, error: "EADDRINUSE" })
    for (const l of lines) {
      assert.equal(new Date(l.ts as string).toISOString(), l.ts)
      delete l.ts
    }
    const svc = "oob-relay"
    assert.deepEqual(lines, [
      { level: "info", svc, event: "link_up", replaced: false },
      {
        level: "error",
        svc,
        event: "listen_error",
        field_level: 2,
        error: "EADDRINUSE",
      },
    ])
  })
})
