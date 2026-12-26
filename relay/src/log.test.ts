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

  it("never throws for fields that cannot be written, and says so in the line", (t) => {
    const lines: Array<Record<string, unknown>> = []
    setSink((l) => lines.push(JSON.parse(l)))
    t.after(() => setSink((l) => void process.stdout.write(l + "\n")))
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const bad = [null, { n: 1n }, circular] as never[]
    for (const fields of bad) log("listen_error", fields)
    assert.equal(lines.length, bad.length)
    for (const { ts, ...line } of lines) {
      assert.equal(new Date(ts as string).toISOString(), ts)
      assert.deepEqual(line, {
        level: "error",
        svc: "oob-relay",
        event: "listen_error",
        fields: "unwritable",
      })
    }
  })
})
