import assert from "node:assert/strict"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { ReplyStore, type PendingReply } from "./telegram-replies.ts"

const entry = (since: number, text = "t"): PendingReply => ({
  session: { id: "s", name: "s" },
  text,
  attempt: 1,
  shown: [],
  ids: [],
  since,
})

const file = async () =>
  join(await mkdtemp(join(tmpdir(), "oob-")), "replies.json")

describe("ReplyStore", () => {
  it("keeps the newest 50 replies of the last day", async () => {
    const f = await file()
    const s = new ReplyStore(f)
    const now = Date.now()
    await s.set("old", entry(now - 25 * 3600_000))
    for (let i = 0; i < 51; i++) await s.set(`k${i}`, entry(now))
    const kept = (await new ReplyStore(f).load(now)).map(([k]) => k)
    assert.equal(kept.length, 50)
    assert.ok(!kept.includes("old") && !kept.includes("k0"))
    assert.deepEqual(await new ReplyStore(f).load(now + 25 * 3600_000), [])
  })

  it("holds at most 1 MiB, and never a reply larger than that", async () => {
    const f = await file()
    const s = new ReplyStore(f)
    const now = Date.now()
    await s.set("a", entry(now, "x".repeat(600_000)))
    await s.set("b", entry(now, "y".repeat(600_000)))
    await s.set("c", entry(now, "z".repeat(2_000_000)))
    assert.ok((await readFile(f)).length <= 1024 * 1024)
    assert.deepEqual(
      (await new ReplyStore(f).load(now)).map(([k]) => k),
      ["b"],
    )
  })
})
