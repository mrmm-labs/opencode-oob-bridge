import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Sessions, toSession } from "./server.ts"

const time = { created: 1, updated: 2, busy: 3, idle: 4 }

describe("the viewed signal of a session", () => {
  it("is false until a viewer marks an idle transition viewed", () => {
    assert.equal(toSession({ id: "a", time }).viewed, false)
    assert.equal(
      toSession({ id: "a", time: { ...time, viewed: 4 } }).viewed,
      true,
    )
  })

  it("is unset when the host sends no time", () => {
    assert.equal(toSession({ id: "a" }).viewed, undefined)
  })

  it("follows the session.viewed event, which is read by the cache only", async () => {
    const s = new Sessions(async (id) => ({ id, time }))
    await s.ensure("a")
    assert.equal(toSession(s.info.get("a")!).viewed, false)
    s.apply({ type: "session.viewed", data: { sessionID: "a", idle: 4 } })
    assert.equal(toSession(s.info.get("a")!).viewed, true)
    assert.equal(s.info.get("a")!.time?.busy, 3, "the rest of the time stays")
    s.apply({ type: "session.viewed", data: { sessionID: "other", idle: 4 } })
    assert.equal(s.info.has("other"), false)
  })

  it("keeps a child's root: only a session with no parent is a root", async () => {
    const s = new Sessions(async (id) =>
      id === "kid" ? { id, parentID: "a", time } : { id, time },
    )
    await s.ensure("kid")
    assert.equal(s.root("kid"), "a")
    assert.equal(s.root("a"), "a")
  })
})

describe("the agent of a session that has none stored", () => {
  it("is asked for again, and a failed or empty answer keeps what is known", async () => {
    const answers = [{ id: "a", title: "Fix" }, undefined, { id: "a" }]
    let asked = 0
    const s = new Sessions(async () => {
      asked++
      return answers.length ? answers.shift() : { id: "a", agent: "ops" }
    }, true)
    assert.equal((await s.load("a"))?.title, "Fix")
    assert.equal((await s.load("a"))?.agent, undefined)
    assert.equal((await s.load("a"))?.agent, "ops")
    assert.equal((await s.load("a"))?.title, "Fix")
    assert.equal(asked, 4, "not asked once it is known")
  })

  it("is taken from a step, which never replaces a selected one", async () => {
    const step = (agent: string) => ({
      type: "session.step.started",
      data: { sessionID: "a", agent },
    })
    const s = new Sessions(async (id) => ({ id }), true)
    await s.ensure("a")
    s.apply(step("build"))
    assert.equal(s.info.get("a")!.agent, "build")
    s.apply(step("title"))
    assert.equal(s.info.get("a")!.agent, "build")
  })

  it("is looked up once at a time, so no older answer replaces a selected one", async () => {
    const answer: ((i: { id: string }) => void)[] = []
    const s = new Sessions(() => new Promise((r) => answer.push(r)), true)
    const both = Promise.all([s.ensure("a"), s.ensure("a")])
    assert.equal(answer.length, 1)
    for (const done of answer) done({ id: "a" })
    await both
    s.apply({
      type: "session.agent.selected",
      data: { sessionID: "a", agent: "ops" },
    })
    assert.equal(s.info.get("a")!.agent, "ops")
  })

  it("changes nothing when no rule reads the agent", async () => {
    let asked = 0
    const s = new Sessions(async (id) => (asked++, { id }))
    await s.load("a")
    await s.load("a")
    s.apply({
      type: "session.step.started",
      data: { sessionID: "a", agent: "build" },
    })
    assert.equal(asked, 1)
    assert.equal(s.info.get("a")!.agent, undefined)
  })
})
