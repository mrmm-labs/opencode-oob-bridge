import assert from "node:assert/strict"
import { mkdtemp, readFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { flushLog, log, logTarget } from "./logger.ts"
import { withLog } from "./logger.test-util.ts"

describe("logger in a test run", () => {
  it("refuses the default log path, and writes to one the test chose", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-log-"))
    const keep = { ...process.env }
    try {
      delete process.env.OPENCODE_OOB_BRIDGE_LOG
      delete process.env.OPENCODE_OOB_BRIDGE_DATA
      delete process.env.OPENCODE_NTFY_BRIDGE_LOG
      delete process.env.OPENCODE_NTFY_BRIDGE_DATA
      process.env.XDG_DATA_HOME = dir
      assert.ok(process.env.NODE_TEST_CONTEXT, "runs under node --test")
      assert.equal(logTarget(), undefined)
      log("should_not_land")
      await flushLog()
      await assert.rejects(stat(join(dir, "opencode")))

      process.env.OPENCODE_OOB_BRIDGE_DATA = join(dir, "data")
      assert.equal(logTarget(), join(dir, "data", "bridge.log"))
      log("lands")
      await flushLog()
      assert.match(
        await readFile(join(dir, "data", "bridge.log"), "utf8"),
        /lands/,
      )
    } finally {
      for (const k of Object.keys(process.env))
        if (!(k in keep)) delete process.env[k]
      Object.assign(process.env, keep)
    }
  })

  it("gives every line ts, level and svc, and keeps a caller's own field of that name apart", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "oobb-log-")), "log.jsonl")
    const keep = process.env.OPENCODE_OOB_BRIDGE_LOG
    process.env.OPENCODE_OOB_BRIDGE_LOG = file
    try {
      log("topic_pin", { outcome: "ok" })
      log("probe_failed", { ts: 1, level: 2, svc: 3, event: 4, t: 5 })
      log("trace_step", {}, "debug")
      log("event_error", { message: "key sk-" + "a".repeat(35) })
      await flushLog()
    } finally {
      if (keep === undefined) delete process.env.OPENCODE_OOB_BRIDGE_LOG
      else process.env.OPENCODE_OOB_BRIDGE_LOG = keep
    }
    const text = await readFile(file, "utf8")
    assert.doesNotMatch(text, /a{35}/)
    const lines = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    for (const l of lines) {
      assert.equal(new Date(l.ts as string).toISOString(), l.ts)
      delete l.ts
    }
    const svc = "opencode-oob-bridge"
    assert.deepEqual(lines.slice(0, 3), [
      { level: "info", svc, event: "topic_pin", outcome: "ok" },
      {
        level: "error",
        svc,
        event: "probe_failed",
        field_ts: 1,
        field_level: 2,
        field_svc: 3,
        field_event: 4,
        field_t: 5,
      },
      { level: "debug", svc, event: "trace_step" },
    ])
  })

  it("never throws for fields that cannot be written, and says so in the line", async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const bad = [null, { n: 1n }, circular] as never[]
    const lines = await withLog(() => {
      for (const fields of bad) log("probe_failed", fields)
    })
    assert.equal(lines.length, bad.length)
    for (const { ts, ...line } of lines) {
      assert.equal(new Date(ts as string).toISOString(), ts)
      assert.deepEqual(line, {
        level: "error",
        svc: "opencode-oob-bridge",
        event: "probe_failed",
        fields: "unwritable",
      })
    }
  })

  it("outside a test run the default path is used", () => {
    assert.match(
      logTarget({ XDG_DATA_HOME: "/x" })!,
      /\/x\/opencode\/oob-bridge\/bridge\.log$/,
    )
    assert.equal(
      logTarget({ NODE_TEST_CONTEXT: "child", XDG_DATA_HOME: "/x" }),
      undefined,
    )
    assert.equal(
      logTarget({
        NODE_TEST_CONTEXT: "child",
        OPENCODE_OOB_BRIDGE_LOG: "/dev/null",
      }),
      "/dev/null",
    )
  })
})
