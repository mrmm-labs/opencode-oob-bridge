import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { sqliteProbe } from "./control.ts"
import { flushLog } from "./logger.ts"

const hasSqlite = (() => {
  try {
    execFileSync("sqlite3", ["-version"])
    return true
  } catch {
    return false
  }
})()

describe("the suspended-session probe", { skip: !hasSqlite }, () => {
  it("lists an idle suspended session with messages, never one whose turn is running", async () => {
    const db = join(await mkdtemp(join(tmpdir(), "oobb-probe-")), "o.db")
    const sql = [
      "create table session_v2 (id text, parent_id text, time_suspended integer, time_busy integer, time_idle integer)",
      "create table session_inbox (id text, session_id text)",
      "insert into session_v2 values ('idle', null, 1000, 500, 900)",
      "insert into session_v2 values ('running', null, 2000, 2000, 1500)",
      "insert into session_v2 values ('never', null, 2000, 2000, null)",
      "insert into session_inbox values ('a', 'idle'), ('b', 'running'), ('c', 'never')",
    ].join(";")
    execFileSync("sqlite3", [db, sql])
    assert.deepEqual(await sqliteProbe(db)(), [
      { id: "idle", pending: 1, since: 1000 },
    ])
  })
})

describe("the probe when sqlite3 cannot answer", () => {
  /** Runs `fn` with only `script` (or nothing) as sqlite3, and gives the log lines it left. */
  const withProgram = async (
    script: string | undefined,
    fn: (use: (script: string) => Promise<void>) => Promise<void>,
  ) => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-probe-"))
    const file = join(dir, "log.jsonl")
    const use = (s: string) =>
      writeFile(join(dir, "sqlite3"), "#!/bin/sh\n" + s + "\n", { mode: 0o755 })
    if (script !== undefined) await use(script)
    const old = {
      PATH: process.env.PATH,
      OPENCODE_OOB_BRIDGE_LOG: process.env.OPENCODE_OOB_BRIDGE_LOG,
    }
    process.env.PATH = dir
    process.env.OPENCODE_OOB_BRIDGE_LOG = file
    try {
      await fn(use)
      await flushLog()
      const text = await readFile(file, "utf8").catch(() => "")
      return text.split("\n").filter((l) => l.includes("probe_failed"))
    } finally {
      for (const [k, v] of Object.entries(old))
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
  }

  for (const [name, script, reason] of [
    ["is missing", undefined, "not found"],
    [
      "exits with an error",
      "echo 'no such table: SECRET' >&2; exit 3",
      "exit 3",
    ],
    ["prints no JSON", "echo SECRET", "unreadable answer"],
  ] as const)
    it(`is unknown, not empty, when sqlite3 ${name}, and says why once`, async () => {
      const lines = await withProgram(script, async () => {
        const probe = sqliteProbe("/private-dir/o.db")
        for (let i = 0; i < 3; i++) assert.equal(await probe(), undefined)
      })
      assert.equal(lines.length, 1, lines.join("\n"))
      const line = JSON.parse(lines[0]) as Record<string, unknown>
      assert.equal(line.program, "sqlite3")
      assert.equal(line.reason, reason)
      assert.doesNotMatch(lines[0], /select|private-dir|SECRET/)
    })

  it("logs each new cause, and an empty answer is still nothing suspended", async () => {
    const lines = await withProgram(undefined, async (use) => {
      const probe = sqliteProbe("/private-dir/o.db")
      assert.equal(await probe(), undefined)
      await use("exit 1")
      assert.equal(await probe(), undefined)
      await use("exit 0")
      assert.deepEqual(await probe(), [])
      await use("exit 1")
      assert.equal(await probe(), undefined)
    })
    assert.deepEqual(
      lines.map((l) => (JSON.parse(l) as { reason: string }).reason),
      ["not found", "exit 1"],
    )
  })
})
