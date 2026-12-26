import assert from "node:assert/strict"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { flushLog } from "./logger.ts"
import { Remote, type Transport } from "./remote.ts"
import { sleep } from "./util.ts"

const installed = async () => ({ version: "test", dir: "/opt/plugin" })

describe("Remote polling", () => {
  it("asks the server at once, however long the install directory takes to read", async () => {
    let read = (_: Awaited<ReturnType<typeof installed>>) => {}
    let calls = 0
    const remote = new Remote({
      call: async () => {
        calls++
        return { sessions: [], channels: [] }
      },
      installed: () => new Promise((ok) => (read = ok)),
    })
    const poll = remote.poll()
    assert.equal(calls, 1)
    read(await installed())
    await poll
  })

  it("backs off while the server refuses, logs the outage once, and recovers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-remote-"))
    const logFile = join(dir, "bridge.log")
    const keep = process.env.OPENCODE_OOB_BRIDGE_LOG
    process.env.OPENCODE_OOB_BRIDGE_LOG = logFile
    let calls = 0
    let refuse = true
    const call: Transport = async () => {
      calls++
      if (refuse) throw new Error("The bridge runs in another OpenCode process")
      return { sessions: [], channels: [] }
    }
    const remote = new Remote({ call, pollMs: 10, installed })
    try {
      void remote.start()
      await sleep(250)
      // Without backoff 250 ms at 10 ms is about 25 calls.
      assert.ok(calls <= 6, "calls: " + calls)
      await flushLog()
      const lines = (await readFile(logFile, "utf8"))
        .split("\n")
        .filter((l) => l.includes("bridge_unreachable"))
      assert.equal(lines.length, 1)
      refuse = false
      await remote.refresh()
      // The wait already scheduled ends within 160 ms; after it the base rate is back.
      await sleep(250)
      const before = calls
      await sleep(80)
      assert.ok(
        calls - before >= 3,
        "back to the base rate: " + (calls - before),
      )
    } finally {
      remote.stop()
      if (keep === undefined) delete process.env.OPENCODE_OOB_BRIDGE_LOG
      else process.env.OPENCODE_OOB_BRIDGE_LOG = keep
    }
  })

  it("start returns the first poll, and stop ends the polling", async () => {
    let calls = 0
    const call: Transport = async () => {
      calls++
      throw new Error("down")
    }
    const remote = new Remote({ call, pollMs: 5, installed })
    await remote.start()
    assert.equal(calls, 1)
    remote.stop()
    await sleep(60)
    assert.equal(calls, 1)
  })
})
