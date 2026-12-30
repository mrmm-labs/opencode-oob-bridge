import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { approvalLines, type View } from "./approval-line.ts"

const URL_ = "https://sb.example/operator/v2/#/approvals/"
const pending = (id: string): View => ({
  state: "pending",
  class: "api.read",
  target: "linear",
  level: 2,
  url: URL_ + id,
})
const answer = (id: string, state: string) => ({
  content: [{ type: "text", text: JSON.stringify({ request_id: id, state }) }],
})
const ASK = "switchboard_sb_access_request"
const GET = "switchboard_sb_lease_get"
const tick = () => new Promise((r) => setTimeout(r, 5))

function rig(file?: string) {
  const views = new Map<string, View>()
  const waiting: Array<() => void> = []
  const lines: Array<Record<string, unknown>> = []
  const woken: Array<[string, string]> = []
  let busy = false
  const a = approvalLines({
    async read(id, wait) {
      if (wait && views.get(id)?.state === "pending")
        await new Promise<void>((r) => waiting.push(r))
      const v = views.get(id)
      if (!v) throw new Error("not_found")
      return v
    },
    async line(session, data) {
      lines.push({ session, ...data })
    },
    async wake(session, text) {
      woken.push([session, text])
    },
    busy: () => busy,
    pause: tick,
    file,
    log: () => {},
  })
  return {
    a,
    views,
    lines,
    woken,
    setBusy: (b: boolean) => (busy = b),
    async decide(id: string, v: View) {
      views.set(id, v)
      for (const r of waiting.splice(0)) r()
      for (let i = 0; i < 4; i++) await tick()
    },
    async ask(id: string, session = "ses_1", tool = ASK, state = "pending") {
      await a.seen(tool, session, answer(id, state))
      for (let i = 0; i < 4; i++) await tick()
    },
  }
}

test("asked, then approved, refused or expired: one line, edited, one wake", async () => {
  for (const [end, word, extra] of [
    [{ state: "active" }, "approved", "Continue the work"],
    [{ state: "denied", reason: "approval_declined" }, "refused", "do not ask"],
    [{ state: "denied", reason: "approval_timeout" }, "expired", "do not ask"],
  ] as const) {
    const g = rig()
    g.views.set("rq_a1", pending("rq_a1"))
    await g.ask("rq_a1")
    assert.equal(g.lines.length, 1)
    assert.equal(g.lines[0]!.link, URL_ + "rq_a1")
    assert.match(
      String(g.lines[0]!.text),
      /Waiting for approval: api\.read on linear, level 2/,
    )
    await g.decide("rq_a1", end)
    assert.equal(g.lines.length, 2)
    assert.equal(g.lines[1]!.replaces, g.lines[0]!.id)
    assert.equal(g.lines[1]!.link, undefined)
    assert.match(String(g.lines[1]!.text), new RegExp(word, "i"))
    assert.equal(g.woken.length, 1)
    assert.equal(g.woken[0]![0], "ses_1")
    assert.match(g.woken[0]![1], new RegExp(`rq_a1 is ${word}`))
    assert.match(g.woken[0]![1], new RegExp(extra, "i"))
  }
})

test("a lease that already ended is not reported as approved", async () => {
  for (const state of ["expired", "released", "revoked"]) {
    const g = rig()
    g.views.set("rq_a1", pending("rq_a1"))
    await g.ask("rq_a1")
    await g.decide("rq_a1", { state })
    assert.match(String(g.lines[1]!.text), /Ended/)
    assert.match(g.woken[0]![1], /rq_a1 is ended.*do not ask/i)
  }
})

test("two requests at once each keep their own line and wake", async () => {
  const g = rig()
  g.views.set("rq_a1", pending("rq_a1"))
  g.views.set("rq_b2", pending("rq_b2"))
  await g.ask("rq_a1")
  await g.ask("rq_b2", "ses_2")
  await g.decide("rq_b2", { state: "active" })
  assert.deepEqual(
    g.woken.map((w) => w[0]),
    ["ses_2"],
  )
  await g.decide("rq_a1", { state: "active" })
  assert.deepEqual(
    g.woken.map((w) => w[0]),
    ["ses_2", "ses_1"],
  )
})

test("an id Switchboard does not know, or from another tool, says nothing", async () => {
  const g = rig()
  await g.ask("rq_dead")
  g.views.set("rq_a1", pending("rq_a1"))
  await g.ask("rq_a1", "ses_1", "shell")
  await g.ask("rq_a1", "ses_1", "evil_sb_access_request")
  await g.ask("rq_a1", "ses_1", "sb_request_access")
  assert.deepEqual([g.lines, g.woken], [[], []])
})

test("a session that read the decision itself is not woken", async () => {
  const g = rig()
  g.views.set("rq_a1", pending("rq_a1"))
  await g.ask("rq_a1")
  g.setBusy(true)
  await g.decide("rq_a1", { state: "active" })
  assert.equal(g.woken.length, 0)
  await g.ask("rq_a1", "ses_1", GET, "active")
  g.setBusy(false)
  for (let i = 0; i < 4; i++) await tick()
  assert.equal(g.woken.length, 0)
  assert.equal(g.lines.length, 2)
})

test("a waiting request is followed again after a restart, without a second line", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "appr-")), "a.json")
  const one = rig(file)
  one.views.set("rq_a1", pending("rq_a1"))
  await one.ask("rq_a1")
  one.a.stop()
  const two = rig(file)
  two.views.set("rq_a1", pending("rq_a1"))
  await two.a.resume()
  await two.decide("rq_a1", { state: "active" })
  assert.equal(two.lines.length, 1)
  assert.equal(two.lines[0]!.replaces, "rq_a1")
  assert.equal(two.woken.length, 1)
})
